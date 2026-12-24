/**
 * Admin Authentication & Signed Session Token Engine (Zero-Dependency Native Crypto)
 * - Supports Email + Password login via POST /api/auth/login -> 12-hour HMAC-SHA256 signed Bearer token
 * - Supports TiDB `admin_users` table (salted scrypt hashes) + `.env` ADMIN_EMAIL / ADMIN_PASSWORD
 * - Backwards-compatible with direct ADMIN_API_KEY Bearer header for API automation
 * - Memory-bounded brute-force protection (LRU cap at 10,000 IPs, 15 fails / 15 min)
 */

const crypto = require('crypto');
const auditLog = require('../services/auditLog');
let bcrypt = null;
try {
  bcrypt = require('bcryptjs');
} catch {
  bcrypt = null;
}

const FAILED_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILED_ATTEMPTS = 15;
const MAX_TRACKED_IPS = 10000;
const SESSION_TTL_SECONDS = 12 * 60 * 60; // 12 hours

const failedAttempts = new Map();

const cleanup = setInterval(() => {
  const now = Date.now();
  for (const [ip, times] of failedAttempts.entries()) {
    const fresh = times.filter((t) => now - t < FAILED_WINDOW_MS);
    if (!fresh.length) failedAttempts.delete(ip);
    else failedAttempts.set(ip, fresh);
  }
}, 10 * 60 * 1000);
if (cleanup.unref) cleanup.unref();

function getClientIp(req) {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function getConfiguredAdminEmail() {
  return (process.env.ADMIN_EMAIL || process.env.ADMIN_NOTIFY_EMAIL || 'hscaviation@gmail.com')
    .trim()
    .toLowerCase();
}

function getConfiguredAdminPasswordHash() {
  return (process.env.ADMIN_PASSWORD_HASH || '').trim();
}

function getConfiguredAdminPassword() {
  const pw = (process.env.ADMIN_PASSWORD || '').trim();
  const apiKey = (process.env.ADMIN_API_KEY || '').trim();
  if (pw && pw !== 'change-this-to-a-strong-admin-password') return pw;
  if (apiKey) return apiKey;
  return pw;
}

function getAllConfiguredSecrets() {
  const secrets = [];
  const pw = (process.env.ADMIN_PASSWORD || '').trim();
  const apiKey = (process.env.ADMIN_API_KEY || '').trim();
  if (pw && pw !== 'change-this-to-a-strong-admin-password') secrets.push(pw);
  if (apiKey && !secrets.includes(apiKey)) secrets.push(apiKey);
  if (!secrets.length && pw) secrets.push(pw);
  return secrets;
}

function getSessionSecret() {
  const explicit = (process.env.ADMIN_SESSION_SECRET || process.env.JWT_SECRET || '').trim();
  if (explicit && explicit !== 'change-this-to-a-random-64-char-session-secret') {
    return explicit;
  }
  const fallback = getConfiguredAdminPasswordHash() || getConfiguredAdminPassword() || 'hsc-aviation-dev-fallback-secret';
  return crypto.createHash('sha256').update(`hsc-session:${fallback}`).digest('hex');
}

function isAdminConfigured() {
  return Boolean(getConfiguredAdminPasswordHash() || getConfiguredAdminPassword());
}

function isDefaultAdminKey() {
  if (getConfiguredAdminPasswordHash()) return false;
  const p = getConfiguredAdminPassword();
  return !p || p === 'change-this-to-a-strong-admin-password';
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// Salted scrypt password hashing for TiDB `admin_users`
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyPassword(password, storedHash) {
  const raw = String(storedHash || '').trim();
  if (!raw) return false;

  // Support bcrypt hashes ($2a$, $2b$, $2y$)
  if (/^\$2[aby]\$\d{2}\$/.test(raw)) {
    if (!bcrypt) {
      console.error('bcryptjs is required to verify bcrypt ADMIN_PASSWORD_HASH');
      return false;
    }
    try {
      return bcrypt.compareSync(String(password), raw);
    } catch {
      return false;
    }
  }

  // Support native scrypt hashes (scrypt$salt$hex)
  const parts = raw.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexHash] = parts;
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return safeEqual(derived, hexHash);
}

// HMAC-SHA256 Signed Session Token (JWT-like: base64url(payload).base64url(sig))
function createSessionToken({ email, name = 'HSC Admin', role = 'superadmin' }) {
  const nowSec = Math.max(Math.floor(Date.now() / 1000), auditLog.getRevokedBeforeSync());
  const payload = {
    sub: String(email || '').toLowerCase(),
    name: String(name || 'HSC Admin'),
    role: String(role || 'superadmin'),
    iat: nowSec,
    exp: nowSec + SESSION_TTL_SECONDS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encoded)
    .digest('base64url');
  return {
    token: `${encoded}.${sig}`,
    expiresInSeconds: SESSION_TTL_SECONDS,
    payload,
  };
}

function verifySessionToken(token, revokedBeforeSec = auditLog.getRevokedBeforeSync()) {
  const raw = String(token || '').trim();
  const dotIdx = raw.indexOf('.');
  if (dotIdx <= 0 || dotIdx === raw.length - 1) return null;

  const encoded = raw.slice(0, dotIdx);
  const sig = raw.slice(dotIdx + 1);
  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encoded)
    .digest('base64url');

  if (!safeEqual(sig, expectedSig)) return null;

  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!payload || !payload.sub || !payload.exp) return null;
    if (Math.floor(Date.now() / 1000) >= Number(payload.exp)) return null;
    if (revokedBeforeSec > 0 && Number(payload.iat || 0) < revokedBeforeSec) {
      return { revoked: true };
    }
    return payload;
  } catch {
    return null;
  }
}

function checkBruteForce(req) {
  const ip = getClientIp(req);
  const now = Date.now();
  const recentFails = (failedAttempts.get(ip) || []).filter((t) => now - t < FAILED_WINDOW_MS);
  return recentFails.length >= MAX_FAILED_ATTEMPTS;
}

function recordAuthFailure(req) {
  const ip = getClientIp(req);
  const now = Date.now();
  const recentFails = (failedAttempts.get(ip) || []).filter((t) => now - t < FAILED_WINDOW_MS);
  if (failedAttempts.has(ip)) failedAttempts.delete(ip);
  if (failedAttempts.size >= MAX_TRACKED_IPS) {
    const oldestKey = failedAttempts.keys().next().value;
    if (oldestKey !== undefined) failedAttempts.delete(oldestKey);
  }
  recentFails.push(now);
  failedAttempts.set(ip, recentFails);
  return {
    attempts: recentFails.length,
    locked: recentFails.length >= MAX_FAILED_ATTEMPTS,
  };
}

function clearAuthFailures(req) {
  const ip = getClientIp(req);
  if (failedAttempts.has(ip)) failedAttempts.delete(ip);
}

async function requireAdmin(req, res, next) {
  if (!isAdminConfigured()) {
    return res.status(503).json({
      ok: false,
      code: 'ADMIN_NOT_CONFIGURED',
      error: 'ยังไม่ได้ตั้งค่า ADMIN_PASSWORD ในไฟล์ backend/.env',
    });
  }

  if (checkBruteForce(req)) {
    return res.status(429).json({
      ok: false,
      code: 'TOO_MANY_AUTH_ATTEMPTS',
      error: 'กรอกรหัสผ่านผิดหลายครั้งเกินไป กรุณารอ 15 นาทีแล้วลองใหม่อีกครั้ง',
    });
  }

  const authHeader = req.headers.authorization || '';
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const provided = bearerToken || String(req.headers['x-admin-key'] || '').trim();

  if (!provided) {
    recordAuthFailure(req);
    return res.status(401).json({
      ok: false,
      code: 'UNAUTHORIZED',
      error: 'กรุณาเข้าสู่ระบบผู้ดูแลก่อนใช้งาน (Unauthorized)',
    });
  }

  // 1. Check signed session token first (including global revocation timestamp)
  const revokedBefore = await auditLog.getSessionsRevokedBefore();
  const session = verifySessionToken(provided, revokedBefore);
  if (session && session.revoked) {
    return res.status(401).json({
      ok: false,
      code: 'SESSION_REVOKED',
      error: 'เซสชันถูกยกเลิกจากการออกจากระบบทุกเครื่อง กรุณาเข้าสู่ระบบใหม่',
    });
  }
  if (session) {
    clearAuthFailures(req);
    req.admin = { email: session.sub, name: session.name, role: session.role };
    return next();
  }

  // 2. Backwards-compatible direct ADMIN_PASSWORD / ADMIN_API_KEY check
  const configuredSecrets = getAllConfiguredSecrets();
  if (configuredSecrets.some((sec) => safeEqual(provided, sec))) {
    clearAuthFailures(req);
    req.admin = { email: getConfiguredAdminEmail(), name: 'HSC Admin', role: 'superadmin' };
    return next();
  }

  recordAuthFailure(req);
  return res.status(401).json({
    ok: false,
    code: 'UNAUTHORIZED',
    error: 'เซสชันหมดอายุหรือรหัสผ่านไม่ถูกต้อง กรุณาเข้าสู่ระบบใหม่',
  });
}

module.exports = {
  requireAdmin,
  isAdminConfigured,
  isDefaultAdminKey,
  getConfiguredAdminEmail,
  getConfiguredAdminPassword,
  getConfiguredAdminPasswordHash,
  safeEqual,
  hashPassword,
  verifyPassword,
  createSessionToken,
  verifySessionToken,
  checkBruteForce,
  recordAuthFailure,
  clearAuthFailures,
};
