/**
 * HSC Aviation — Security Audit Trail & Global Session Revocation Service
 * - Logs authentication events (LOGIN_SUCCESS, LOGIN_FAILED, ACCOUNT_LOCKED, LOGOUT, LOGOUT_ALL_DEVICES)
 *   and admin inquiry operations (status changes, spam, soft-delete, restore, permanent delete, replies)
 * - Persists `sessions_revoked_before` in TiDB `admin_security_state` + 10s memory cache so
 *   "ออกจากระบบทุกเครื่อง" revokes every device instantly and survives server restarts
 */

const db = require('../config/db');

const REVOCATION_KEY = 'sessions_revoked_before';
const REVOCATION_CACHE_TTL_MS = 10000;

let cachedRevokedBeforeSec = 0;
let revocationLoadedAt = 0;

function getRequestIp(req) {
  return String(req?.ip || req?.socket?.remoteAddress || '').slice(0, 64) || null;
}

function getRequestUa(req) {
  return String(req?.headers?.['user-agent'] || '').slice(0, 300) || null;
}

async function recordAuditEvent({
  action,
  severity = 'info',
  actorEmail = null,
  targetType = null,
  targetId = null,
  summary = '',
  req = null,
}) {
  if (!db.isDbConfigured()) return false;
  try {
    await db.query(
      `INSERT INTO admin_audit_logs
        (action, severity, actor_email, target_type, target_id, summary, ip_address, user_agent)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        String(action || 'ADMIN_ACTION').slice(0, 64),
        ['info', 'warning', 'critical'].includes(severity) ? severity : 'info',
        actorEmail ? String(actorEmail).slice(0, 190) : null,
        targetType ? String(targetType).slice(0, 64) : null,
        targetId !== null && targetId !== undefined ? String(targetId).slice(0, 64) : null,
        String(summary || action).slice(0, 500),
        getRequestIp(req),
        getRequestUa(req),
      ]
    );
    return true;
  } catch (err) {
    // Never break a user/admin request if audit table is unavailable in offline mocks
    if (err.code !== 'ER_NO_SUCH_TABLE' && err.code !== 'ER_BAD_DB_ERROR') {
      console.warn('auditLog write skipped:', err.code || err.message);
    }
    return false;
  }
}

async function getRecentAuditLogs(limit = 50) {
  if (!db.isDbConfigured()) return [];
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 100);
  try {
    return await db.query(
      `SELECT id, action, severity, actor_email, target_type, target_id, summary, ip_address, user_agent, created_at
       FROM admin_audit_logs
       ORDER BY created_at DESC
       LIMIT ${safeLimit}`
    );
  } catch {
    return [];
  }
}

function getRevokedBeforeSync() {
  return cachedRevokedBeforeSec;
}

async function getSessionsRevokedBefore({ force = false } = {}) {
  const now = Date.now();
  if (!force && revocationLoadedAt > 0 && now - revocationLoadedAt < REVOCATION_CACHE_TTL_MS) {
    return cachedRevokedBeforeSec;
  }
  revocationLoadedAt = now;
  if (!db.isDbConfigured()) return cachedRevokedBeforeSec;

  try {
    const rows = await db.query(
      'SELECT state_value FROM admin_security_state WHERE state_key = ? LIMIT 1',
      [REVOCATION_KEY]
    );
    if (rows && rows.length > 0) {
      const parsed = Number(rows[0].state_value) || 0;
      if (parsed > cachedRevokedBeforeSec) {
        cachedRevokedBeforeSec = parsed;
      }
    }
  } catch {
    // Ignore when table doesn't exist in mock tests
  }
  return cachedRevokedBeforeSec;
}

async function revokeAllSessions({ actorEmail, req } = {}) {
  // Revoke all tokens issued strictly before or at the current second
  const revokedAtSec = Math.floor(Date.now() / 1000) + 1;
  cachedRevokedBeforeSec = Math.max(cachedRevokedBeforeSec, revokedAtSec);
  revocationLoadedAt = Date.now();

  if (db.isDbConfigured()) {
    try {
      await db.query(
        `INSERT INTO admin_security_state (state_key, state_value)
         VALUES (?, ?)
         ON DUPLICATE KEY UPDATE state_value = VALUES(state_value), updated_at = CURRENT_TIMESTAMP`,
        [REVOCATION_KEY, String(cachedRevokedBeforeSec)]
      );
    } catch (err) {
      if (err.code !== 'ER_NO_SUCH_TABLE' && err.code !== 'ER_BAD_DB_ERROR') {
        console.warn('admin_security_state update warning:', err.code || err.message);
      }
    }
  }

  await recordAuditEvent({
    action: 'LOGOUT_ALL_DEVICES',
    severity: 'warning',
    actorEmail,
    targetType: 'session',
    summary: `สั่งออกจากระบบทุกเครื่อง (ยกเลิก Session ที่ออกก่อน ${new Date(cachedRevokedBeforeSec * 1000).toISOString()})`,
    req,
  });

  return cachedRevokedBeforeSec;
}

function resetRevocationCacheForTests() {
  cachedRevokedBeforeSec = 0;
  revocationLoadedAt = 0;
}

module.exports = {
  recordAuditEvent,
  getRecentAuditLogs,
  getRevokedBeforeSync,
  getSessionsRevokedBefore,
  revokeAllSessions,
  resetRevocationCacheForTests,
};
