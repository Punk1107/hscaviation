/**
 * HSC Aviation — Admin Authentication Routes (Email + Password -> Signed Session Token)
 *
 *   POST /api/auth/login    Authenticate admin with email & password (TiDB admin_users OR backend/.env)
 *   GET  /api/auth/me       Verify active session token & return profile + system status
 */

const express = require('express');
const db = require('../config/db');
const mailer = require('../config/mailer');
const auditLog = require('../services/auditLog');
const {
  requireAdmin,
  isAdminConfigured,
  getConfiguredAdminEmail,
  getConfiguredAdminPassword,
  getConfiguredAdminPasswordHash,
  safeEqual,
  verifyPassword,
  createSessionToken,
  checkBruteForce,
  recordAuthFailure,
  clearAuthFailures,
} = require('../middleware/adminAuth');

const router = express.Router();
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

router.post('/login', async (req, res) => {
  try {
    if (checkBruteForce(req)) {
      auditLog.recordAuditEvent({
        action: 'ACCOUNT_LOCKED',
        severity: 'critical',
        actorEmail: String(req.body?.email || '').trim().toLowerCase() || null,
        targetType: 'auth',
        summary: 'บัญชี/IP ถูกล็อกชั่วคราว 15 นาทีเนื่องจากพยายามเข้าสู่ระบบผิดเกินกำหนด',
        req,
      }).catch(() => {});
      return res.status(429).json({
        ok: false,
        code: 'TOO_MANY_AUTH_ATTEMPTS',
        error: 'กรอกรหัสผ่านผิดหลายครั้งเกินไป กรุณารอ 15 นาทีแล้วลองใหม่อีกครั้ง',
      });
    }

    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '').trim();

    if (!email || !EMAIL_REGEX.test(email)) {
      return res.status(400).json({
        ok: false,
        code: 'INVALID_EMAIL',
        error: 'กรุณาระบุอีเมลผู้ดูแลระบบที่ถูกต้อง',
      });
    }
    if (!password) {
      return res.status(400).json({
        ok: false,
        code: 'MISSING_PASSWORD',
        error: 'กรุณาระบุรหัสผ่านผู้ดูแลระบบ',
      });
    }

    let authenticatedAdmin = null;

    // 1. Check TiDB `admin_users` table first (if DB is configured and table exists)
    if (db.isDbConfigured()) {
      try {
        const rows = await db.query(
          'SELECT id, email, display_name, password_hash, role, is_active FROM admin_users WHERE email = ? LIMIT 1',
          [email]
        );
        if (rows.length > 0) {
          const user = rows[0];
          if (!user.is_active) {
            recordAuthFailure(req);
            return res.status(403).json({
              ok: false,
              code: 'ACCOUNT_DISABLED',
              error: 'บัญชีผู้ดูแลระบบนี้ถูกระงับการใช้งาน',
            });
          }
          if (verifyPassword(password, user.password_hash)) {
            authenticatedAdmin = {
              email: user.email,
              name: user.display_name || 'HSC Admin',
              role: user.role || 'staff',
            };
            db.query('UPDATE admin_users SET last_login_at = CURRENT_TIMESTAMP WHERE id = ?', [user.id]).catch(() => {});
          }
        }
      } catch (err) {
        // If `admin_users` table isn't created yet or DB is offline, safely fall back to .env credentials
        if (err.code !== 'ER_NO_SUCH_TABLE' && err.code !== 'ER_BAD_DB_ERROR') {
          console.warn('admin_users lookup fallback to .env:', err.code || err.message);
        }
      }
    }

    // 2. Fallback to configured `.env` ADMIN_EMAIL + ADMIN_PASSWORD_HASH (bcrypt/scrypt) or ADMIN_PASSWORD
    if (!authenticatedAdmin && isAdminConfigured()) {
      const envEmail = getConfiguredAdminEmail();
      const envHash = getConfiguredAdminPasswordHash();
      const envPassword = getConfiguredAdminPassword();

      if (safeEqual(email, envEmail)) {
        const hashOk = envHash ? verifyPassword(password, envHash) : false;
        const plainOk = !envHash && envPassword ? safeEqual(password, envPassword) : false;
        if (hashOk || plainOk) {
          authenticatedAdmin = {
            email: envEmail,
            name: 'HSC Aviation Admin',
            role: 'superadmin',
          };
        }
      }
    }

    if (!authenticatedAdmin) {
      const failState = recordAuthFailure(req);
      auditLog.recordAuditEvent({
        action: failState.locked ? 'ACCOUNT_LOCKED' : 'LOGIN_FAILED',
        severity: failState.locked ? 'critical' : 'warning',
        actorEmail: email,
        targetType: 'auth',
        summary: failState.locked
          ? `พยายามเข้าสู่ระบบผิดครบ ${failState.attempts} ครั้ง — ล็อกอัตโนมัติ 15 นาที`
          : `เข้าสู่ระบบไม่สำเร็จ (${email}) ครั้งที่ ${failState.attempts}`,
        req,
      }).catch(() => {});
      return res.status(401).json({
        ok: false,
        code: 'INVALID_CREDENTIALS',
        error: 'อีเมลหรือรหัสผ่านผู้ดูแลระบบไม่ถูกต้อง',
      });
    }

    clearAuthFailures(req);
    const { token, expiresInSeconds } = createSessionToken(authenticatedAdmin);

    auditLog.recordAuditEvent({
      action: 'LOGIN_SUCCESS',
      severity: 'info',
      actorEmail: authenticatedAdmin.email,
      targetType: 'auth',
      summary: `เข้าสู่ระบบหลังบ้านสำเร็จ (${authenticatedAdmin.name})`,
      req,
    }).catch(() => {});

    return res.json({
      ok: true,
      token,
      expiresInSeconds,
      admin: authenticatedAdmin,
    });
  } catch (err) {
    console.error(`[${req.requestId || '-'}] POST /api/auth/login error:`, err.message);
    return res.status(500).json({ ok: false, error: 'ไม่สามารถเข้าสู่ระบบได้ในขณะนี้' });
  }
});

router.get('/me', requireAdmin, async (req, res) => {
  const dbStatus = await db.testConnection();
  return res.json({
    ok: true,
    authenticated: true,
    admin: req.admin,
    database: dbStatus,
    emailProvider: mailer.getEmailProvider(),
    resendConfigured: mailer.isEmailConfigured(),
  });
});

router.post('/logout', requireAdmin, async (req, res) => {
  const reason = String(req.body?.reason || '').trim();
  const isIdle = reason === 'inactivity_timeout';
  await auditLog.recordAuditEvent({
    action: isIdle ? 'AUTO_LOGOUT_IDLE' : 'LOGOUT',
    severity: 'info',
    actorEmail: req.admin?.email || null,
    targetType: 'session',
    summary: isIdle
      ? 'ออกจากระบบอัตโนมัติเนื่องจากไม่มีการใช้งานเกิน 30 นาที'
      : 'ผู้ดูแลระบบกดออกจากระบบ',
    req,
  });
  return res.json({ ok: true, message: 'ออกจากระบบเรียบร้อยแล้ว' });
});

router.post('/logout-all', requireAdmin, async (req, res) => {
  try {
    const revokedBefore = await auditLog.revokeAllSessions({
      actorEmail: req.admin?.email || null,
      req,
    });
    return res.json({
      ok: true,
      revokedBefore,
      message: 'ออกจากระบบทุกอุปกรณ์เรียบร้อยแล้ว เซสชันเก่าทั้งหมดถูกยกเลิกทันที',
    });
  } catch (err) {
    console.error(`[${req.requestId || '-'}] POST /api/auth/logout-all error:`, err.message);
    return res.status(500).json({ ok: false, error: 'ไม่สามารถยกเลิกเซสชันทั้งหมดได้ในขณะนี้' });
  }
});

module.exports = router;
