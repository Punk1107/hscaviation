/**
 * HSC Aviation — High-Performance Customer Inquiries & Resend Reply REST API
 *
 * Optimizations & Stability:
 * - Idempotency-Key deduplication on POST /api/inquiries (5-min bounded LRU)
 * - Bounded async EmailQueue dispatch (never stalls customer HTTP response if Resend is slow)
 * - Eliminated N+1 correlated subquery (batched IN(...) index lookup for current page only)
 * - Short-TTL (10s) status counts cache with instant write invalidation
 * - Atomic TiDB transactions for multi-table reply writes & 64-bit BIGINT ID safety
 */

const crypto = require('crypto');
const express = require('express');
const db = require('../config/db');
const mailer = require('../config/mailer');
const emailQueue = require('../services/emailQueue');
const auditLog = require('../services/auditLog');
const { requireAdmin } = require('../middleware/adminAuth');
const { createRateLimiter } = require('../middleware/rateLimit');

const router = express.Router();
const inquiryLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, maxRequests: 10 });

const VALID_STATUSES = new Set(['new', 'in_progress', 'replied', 'closed', 'spam']);
const VALID_FILTER_STATUSES = new Set(['all', 'new', 'in_progress', 'replied', 'closed', 'spam', 'deleted']);
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_REGEX = /^[0-9+\-().\s]{6,50}$/;
const UINT64_ID_REGEX = /^[1-9]\d{0,19}$/;

// Bounded Idempotency Cache (prevents duplicate inquiries on flaky mobile retries)
const IDEMPOTENCY_TTL_MS = 5 * 60 * 1000;
const MAX_IDEMPOTENCY_KEYS = 1000;
const idempotencyCache = new Map();

function getIdempotentResponse(key) {
  if (!key) return null;
  const entry = idempotencyCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    idempotencyCache.delete(key);
    return null;
  }
  return entry.response;
}

function setIdempotentResponse(key, response) {
  if (!key) return;
  if (idempotencyCache.has(key)) idempotencyCache.delete(key);
  if (idempotencyCache.size >= MAX_IDEMPOTENCY_KEYS) {
    const oldest = idempotencyCache.keys().next().value;
    if (oldest !== undefined) idempotencyCache.delete(oldest);
  }
  idempotencyCache.set(key, { response, expiresAt: Date.now() + IDEMPOTENCY_TTL_MS });
}

// Short-TTL Status Counts Cache (invalidated immediately on any write)
const COUNTS_CACHE_TTL_MS = 10000;
let countsCache = { value: null, expiresAt: 0 };

function invalidateCountsCache() {
  countsCache = { value: null, expiresAt: 0 };
}

async function getStatusCounts() {
  const now = Date.now();
  if (countsCache.value && now < countsCache.expiresAt) {
    return countsCache.value;
  }
  const [countRows, trashRows] = await Promise.all([
    db.query('SELECT status, COUNT(*) AS total FROM inquiries WHERE deleted_at IS NULL GROUP BY status'),
    db.query('SELECT COUNT(*) AS total FROM inquiries WHERE deleted_at IS NOT NULL').catch(() => [{ total: 0 }]),
  ]);
  const counts = {
    all: 0,
    new: 0,
    in_progress: 0,
    replied: 0,
    closed: 0,
    spam: 0,
    deleted: Number(trashRows?.[0]?.total) || 0,
  };
  countRows.forEach((row) => {
    const n = Number(row.total) || 0;
    if (Object.prototype.hasOwnProperty.call(counts, row.status)) {
      counts[row.status] = n;
    }
    counts.all += n;
  });
  countsCache = { value: counts, expiresAt: now + COUNTS_CACHE_TTL_MS };
  return counts;
}

function parseId(raw) {
  const s = String(raw || '').trim();
  return UINT64_ID_REGEX.test(s) ? s : null;
}

function escapeLike(str) {
  return str.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

function generateTicketCode() {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `HSC-${y}${m}${d}-${rand}`;
}

function validateInquiryInput(body) {
  const fullName = String(body?.full_name || body?.name || '').trim();
  const organization = String(body?.organization || '').trim();
  const email = String(body?.email || '').trim().toLowerCase();
  const phone = String(body?.phone || '').trim();
  const topic = String(body?.topic || '').trim();
  const message = String(body?.message || '').trim();

  if (fullName.length < 2 || fullName.length > 150) {
    return { error: 'กรุณาระบุชื่อ-นามสกุลผู้ติดต่อ (2–150 ตัวอักษร)', field: 'full_name' };
  }
  if (organization.length > 200) {
    return { error: 'ชื่อหน่วยงานต้องไม่เกิน 200 ตัวอักษร', field: 'organization' };
  }
  if (!email || email.length > 190 || !EMAIL_REGEX.test(email)) {
    return { error: 'กรุณาระบุอีเมลที่ถูกต้องเพื่อให้ทีมงานตอบกลับได้', field: 'email' };
  }
  if (!PHONE_REGEX.test(phone)) {
    return { error: 'กรุณาระบุเบอร์โทรศัพท์ที่ถูกต้อง (6–50 ตัวอักษร)', field: 'phone' };
  }
  if (topic.length < 2 || topic.length > 200) {
    return { error: 'กรุณาเลือกหัวข้อบริการที่สนใจ', field: 'topic' };
  }
  if (message.length < 5 || message.length > 5000) {
    return { error: 'กรุณาระบุรายละเอียดที่ต้องการสอบถาม (5–5,000 ตัวอักษร)', field: 'message' };
  }

  return { data: { fullName, organization, email, phone, topic, message } };
}

function validateReplyInput(body) {
  const senderName = String(body?.sender_name || 'ทีมงาน HSC Aviation').trim();
  const subject = String(body?.subject || '').trim();
  const replyMessage = String(body?.reply_message || '').trim();

  if (senderName.length < 2 || senderName.length > 120) {
    return { error: 'ชื่อผู้ตอบกลับต้องมีความยาว 2–120 ตัวอักษร', field: 'sender_name' };
  }
  if (subject.length > 255) {
    return { error: 'หัวข้ออีเมลต้องไม่เกิน 255 ตัวอักษร', field: 'subject' };
  }
  if (replyMessage.length < 2 || replyMessage.length > 10000) {
    return { error: 'กรุณาระบุข้อความตอบกลับลูกค้า (2–10,000 ตัวอักษร)', field: 'reply_message' };
  }

  return { data: { senderName, subject, replyMessage } };
}

function ensureDbReady(res) {
  if (!db.isDbConfigured()) {
    res.status(503).json({
      ok: false,
      code: 'DB_NOT_CONFIGURED',
      error: 'ระบบฐานข้อมูล TiDB ยังไม่ได้ตั้งค่าใน backend/.env กรุณาใส่ค่า TiDB และรัน npm run db:init ก่อนใช้งาน',
    });
    return false;
  }
  return true;
}

async function insertInquiryWithUniqueTicket({ fullName, organization, email, phone, topic, message, sourceIp }) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const ticketCode = generateTicketCode();
    try {
      const insertResult = await db.query(
        `INSERT INTO inquiries
          (ticket_code, full_name, organization, email, phone, topic, message, status, source_ip)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'new', ?)`,
        [ticketCode, fullName, organization || null, email, phone, topic, message, sourceIp]
      );
      return { inquiryId: String(insertResult.insertId), ticketCode };
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY' && attempt < 2) {
        continue;
      }
      throw err;
    }
  }
  throw new Error('Could not generate unique ticket code');
}

async function logEmailSafe({ inquiryId, emailType, recipientEmail, subject, result }) {
  try {
    await db.query(
      `INSERT INTO email_logs
        (inquiry_id, email_type, recipient_email, subject, resend_email_id, status, error_message)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        inquiryId || null,
        emailType,
        recipientEmail,
        mailer.sanitizeHeader(subject).slice(0, 255),
        result.id || null,
        result.status || 'failed',
        result.error ? String(result.error).slice(0, 1000) : null,
      ]
    );
  } catch (err) {
    console.error('Failed to write email_logs:', err.message);
  }
}

function mapDbError(err, fallbackMsg) {
  if (err.code === 'DB_CIRCUIT_OPEN') {
    return { status: 503, code: 'DB_CIRCUIT_OPEN', error: err.message };
  }
  if (err.code === 'ER_NO_SUCH_TABLE' || err.code === 'ER_BAD_DB_ERROR') {
    return {
      status: 503,
      code: 'DB_SCHEMA_MISSING',
      error: 'ยังไม่ได้สร้างตารางฐานข้อมูลบน TiDB กรุณารันคำสั่ง npm run db:init ในโฟลเดอร์ backend',
    };
  }
  if (err.code === 'ER_ACCESS_DENIED_ERROR') {
    return {
      status: 503,
      code: 'DB_AUTH_FAILED',
      error: 'ชื่อผู้ใช้หรือรหัสผ่าน TiDB ไม่ถูกต้อง กรุณาตรวจสอบ backend/.env',
    };
  }
  if (err.code === 'ENOTFOUND' || err.code === 'ECONNREFUSED' || err.code === 'ETIMEDOUT' || err.code === 'PROTOCOL_SEQUENCE_TIMEOUT') {
    return {
      status: 503,
      code: 'DB_UNREACHABLE',
      error: 'ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ TiDB ได้ในขณะนี้ กรุณาลองใหม่อีกครั้ง',
    };
  }
  return { status: 500, code: 'INTERNAL_ERROR', error: fallbackMsg };
}

// ============================================================================
// PUBLIC: Submit Customer Inquiry (Idempotent + Non-Blocking Email Queue)
// ============================================================================
router.post('/', inquiryLimiter, async (req, res) => {
  try {
    // Silent honeypot spam trap
    if (req.body && String(req.body.website_hp || '').trim() !== '') {
      return res.status(201).json({
        ok: true,
        message: 'บันทึกข้อมูลการติดต่อเรียบร้อยแล้ว',
        data: {
          id: '0',
          ticket_code: generateTicketCode(),
          customer_email_status: 'skipped',
          admin_email_status: 'skipped',
        },
      });
    }

    // Check Idempotency-Key header for safe mobile network retries
    const rawIdemKey = String(req.headers['x-idempotency-key'] || '').trim().slice(0, 80);
    if (rawIdemKey) {
      const cached = getIdempotentResponse(rawIdemKey);
      if (cached) {
        res.setHeader('X-Idempotent-Replay', 'true');
        return res.status(200).json(cached);
      }
    }

    const validation = validateInquiryInput(req.body);
    if (validation.error) {
      return res.status(400).json({
        ok: false,
        code: 'VALIDATION_ERROR',
        field: validation.field,
        error: validation.error,
      });
    }

    if (!ensureDbReady(res)) return;

    const { fullName, organization, email, phone, topic, message } = validation.data;
    const sourceIp = String(req.ip || req.socket?.remoteAddress || '').slice(0, 64) || null;

    // 1. Durably persist inquiry into TiDB first
    const { inquiryId, ticketCode } = await insertInquiryWithUniqueTicket({
      fullName,
      organization,
      email,
      phone,
      topic,
      message,
      sourceIp,
    });
    invalidateCountsCache();

    const inquiry = {
      id: inquiryId,
      ticket_code: ticketCode,
      full_name: fullName,
      organization: organization || null,
      email,
      phone,
      topic,
      message,
      status: 'new',
    };

    const customerSubject = `[${ticketCode}] ยืนยันการรับข้อความติดต่อ — HSC Aviation`;
    const adminSubject = `[New Inquiry ${ticketCode}] ${topic} — ${fullName}`;
    const adminRecipient = mailer.getAdminNotifyEmails().join(', ').slice(0, 255);

    // 2. Dispatch both Resend jobs through bounded async worker queue
    // Fast-waits up to 1.2s; if Resend is slow, responds immediately while background finishes & logs!
    const [customerResult, adminResult] = await Promise.all([
      emailQueue.enqueue(
        async () => {
          const r = await mailer.sendCustomerConfirmation(inquiry);
          await logEmailSafe({
            inquiryId,
            emailType: 'customer_confirmation',
            recipientEmail: email,
            subject: customerSubject,
            result: r,
          });
          return r;
        },
        { fastWaitMs: 1200 }
      ),
      emailQueue.enqueue(
        async () => {
          const r = await mailer.sendAdminNotification(inquiry);
          await logEmailSafe({
            inquiryId,
            emailType: 'admin_notification',
            recipientEmail: adminRecipient,
            subject: adminSubject,
            result: r,
          });
          return r;
        },
        { fastWaitMs: 1200 }
      ),
    ]);

    const responseBody = {
      ok: true,
      message: 'บันทึกข้อมูลการติดต่อเรียบร้อยแล้ว ทีมงาน HSC Aviation จะติดต่อกลับโดยเร็วที่สุด',
      data: {
        id: inquiryId,
        ticket_code: ticketCode,
        customer_email_status: customerResult.status,
        admin_email_status: adminResult.status,
      },
    };

    if (rawIdemKey) {
      setIdempotentResponse(rawIdemKey, responseBody);
    }

    return res.status(201).json(responseBody);
  } catch (err) {
    console.error(`[${req.requestId || '-'}] POST /api/inquiries error:`, err.code || '', err.message);
    const mapped = mapDbError(
      err,
      'ไม่สามารถบันทึกข้อมูลได้ในขณะนี้ กรุณาลองใหม่อีกครั้งหรือโทร 082-7961799'
    );
    return res.status(mapped.status).json({ ok: false, code: mapped.code, error: mapped.error });
  }
});

// ============================================================================
// ADMIN: Verify Admin Key
// ============================================================================
router.get('/auth/verify', requireAdmin, async (req, res) => {
  const dbStatus = await db.testConnection();
  return res.json({
    ok: true,
    authenticated: true,
    database: dbStatus,
    emailProvider: mailer.getEmailProvider(),
    emailConfigured: mailer.isEmailConfigured(),
    resendConfigured: mailer.isEmailConfigured(),
  });
});

// ============================================================================
// ADMIN: Paginated Inquiries List (No N+1 Subquery + Cached Status Counts)
// ============================================================================
router.get('/', requireAdmin, async (req, res) => {
  if (!ensureDbReady(res)) return;

  try {
    const rawStatus = String(req.query.status || 'all').trim();
    if (!VALID_FILTER_STATUSES.has(rawStatus)) {
      return res.status(400).json({
        ok: false,
        code: 'INVALID_STATUS',
        error: 'ค่า status ไม่ถูกต้อง',
      });
    }

    const search = String(req.query.q || '').trim().slice(0, 120);
    const page = Math.max(Number.parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 25, 1), 100);
    const offset = (page - 1) * limit;

    const whereClauses = [];
    const params = [];

    if (rawStatus === 'deleted') {
      whereClauses.push('i.deleted_at IS NOT NULL');
    } else {
      whereClauses.push('i.deleted_at IS NULL');
      if (rawStatus !== 'all') {
        whereClauses.push('i.status = ?');
        params.push(rawStatus);
      }
    }

    if (search) {
      const like = `%${escapeLike(search)}%`;
      whereClauses.push(
        "(i.ticket_code LIKE ? ESCAPE '\\\\' OR i.full_name LIKE ? ESCAPE '\\\\' OR i.organization LIKE ? ESCAPE '\\\\' OR i.email LIKE ? ESCAPE '\\\\' OR i.phone LIKE ? ESCAPE '\\\\' OR i.topic LIKE ? ESCAPE '\\\\' OR i.message LIKE ? ESCAPE '\\\\')"
      );
      params.push(like, like, like, like, like, like, like);
    }

    const whereSql = whereClauses.length ? `WHERE ${whereClauses.join(' AND ')}` : '';

    // 1. Run page query, filtered total, and cached status counts in parallel
    const [inquiries, filteredTotalRows, counts] = await Promise.all([
      db.query(
        `SELECT
           i.id, i.ticket_code, i.full_name, i.organization, i.email, i.phone,
           i.topic, LEFT(i.message, 200) AS message_preview, i.status, i.deleted_at, i.created_at, i.updated_at
         FROM inquiries i
         ${whereSql}
         ORDER BY i.created_at DESC
         LIMIT ${limit} OFFSET ${offset}`,
        params
      ),
      db.query(`SELECT COUNT(*) AS total FROM inquiries i ${whereSql}`, params),
      getStatusCounts(),
    ]);

    // 2. Single batched IN(...) query for reply counts of ONLY the current page IDs (zero N+1!)
    let replyCountMap = new Map();
    if (inquiries.length > 0) {
      const ids = inquiries.map((row) => String(row.id));
      const placeholders = ids.map(() => '?').join(', ');
      const replyRows = await db.query(
        `SELECT inquiry_id, COUNT(*) AS reply_count
         FROM inquiry_replies
         WHERE inquiry_id IN (${placeholders})
         GROUP BY inquiry_id`,
        ids
      );
      replyCountMap = new Map(replyRows.map((r) => [String(r.inquiry_id), Number(r.reply_count) || 0]));
    }

    const enriched = inquiries.map((row) => ({
      ...row,
      reply_count: replyCountMap.get(String(row.id)) || 0,
    }));

    const filteredTotal = Number(filteredTotalRows[0]?.total) || 0;
    const totalPages = Math.max(1, Math.ceil(filteredTotal / limit));

    return res.json({
      ok: true,
      counts,
      pagination: {
        page,
        limit,
        total: filteredTotal,
        totalPages,
      },
      data: enriched,
    });
  } catch (err) {
    console.error(`[${req.requestId || '-'}] GET /api/inquiries error:`, err.code || '', err.message);
    const mapped = mapDbError(err, 'ไม่สามารถดึงข้อมูลรายการติดต่อได้');
    return res.status(mapped.status).json({ ok: false, code: mapped.code, error: mapped.error });
  }
});

// ============================================================================
// ADMIN: Get Single Inquiry + Reply History + Email Logs
// ============================================================================
router.get('/:id', requireAdmin, async (req, res) => {
  if (!ensureDbReady(res)) return;

  try {
    const id = parseId(req.params.id);
    if (!id) {
      return res.status(400).json({ ok: false, code: 'INVALID_ID', error: 'รหัสรายการไม่ถูกต้อง' });
    }

    // Parallel fetch of inquiry + replies + email logs (saves a full round-trip to TiDB Cloud!)
    const [rows, replies, emailLogs] = await Promise.all([
      db.query('SELECT * FROM inquiries WHERE id = ? LIMIT 1', [id]),
      db.query('SELECT * FROM inquiry_replies WHERE inquiry_id = ? ORDER BY created_at DESC LIMIT 100', [id]),
      db.query('SELECT * FROM email_logs WHERE inquiry_id = ? ORDER BY created_at DESC LIMIT 100', [id]),
    ]);

    if (!rows.length) {
      return res.status(404).json({ ok: false, code: 'NOT_FOUND', error: 'ไม่พบข้อมูลรายการติดต่อนี้' });
    }

    return res.json({
      ok: true,
      data: {
        ...rows[0],
        replies,
        email_logs: emailLogs,
      },
    });
  } catch (err) {
    console.error(`[${req.requestId || '-'}] GET /api/inquiries/:id error:`, err.code || '', err.message);
    const mapped = mapDbError(err, 'ไม่สามารถดึงรายละเอียดรายการนี้ได้');
    return res.status(mapped.status).json({ ok: false, code: mapped.code, error: mapped.error });
  }
});

// ============================================================================
// ADMIN: Update Inquiry Status
// ============================================================================
router.patch('/:id/status', requireAdmin, async (req, res) => {
  if (!ensureDbReady(res)) return;

  try {
    const id = parseId(req.params.id);
    const status = String(req.body?.status || '').trim();

    if (!id) {
      return res.status(400).json({ ok: false, code: 'INVALID_ID', error: 'รหัสรายการไม่ถูกต้อง' });
    }
    if (!VALID_STATUSES.has(status)) {
      return res.status(400).json({
        ok: false,
        code: 'INVALID_STATUS',
        error: 'สถานะต้องเป็น new, in_progress, replied, closed หรือ spam เท่านั้น',
      });
    }

    const result = await db.query('UPDATE inquiries SET status = ? WHERE id = ?', [status, id]);
    if (result.affectedRows === 0) {
      return res.status(404).json({ ok: false, code: 'NOT_FOUND', error: 'ไม่พบข้อมูลรายการติดต่อนี้' });
    }
    invalidateCountsCache();

    auditLog.recordAuditEvent({
      action: status === 'spam' ? 'INQUIRY_SPAM' : 'INQUIRY_STATUS_CHANGED',
      severity: status === 'spam' ? 'warning' : 'info',
      actorEmail: req.admin?.email || null,
      targetType: 'inquiry',
      targetId: id,
      summary: `เปลี่ยนสถานะข้อความ #${id} เป็น "${status}"`,
      req,
    }).catch(() => {});

    return res.json({ ok: true, data: { id, status } });
  } catch (err) {
    console.error(`[${req.requestId || '-'}] PATCH /api/inquiries/:id/status error:`, err.code || '', err.message);
    const mapped = mapDbError(err, 'ไม่สามารถอัปเดตสถานะได้');
    return res.status(mapped.status).json({ ok: false, code: mapped.code, error: mapped.error });
  }
});

// ============================================================================
// ADMIN: Send Official Reply Email via Resend (Atomic TiDB Transaction)
// ============================================================================
router.post('/:id/reply', requireAdmin, async (req, res) => {
  if (!ensureDbReady(res)) return;

  try {
    const id = parseId(req.params.id);
    if (!id) {
      return res.status(400).json({ ok: false, code: 'INVALID_ID', error: 'รหัสรายการไม่ถูกต้อง' });
    }

    const validation = validateReplyInput(req.body);
    if (validation.error) {
      return res.status(400).json({
        ok: false,
        code: 'VALIDATION_ERROR',
        field: validation.field,
        error: validation.error,
      });
    }

    const rows = await db.query('SELECT * FROM inquiries WHERE id = ? LIMIT 1', [id]);
    if (!rows.length) {
      return res.status(404).json({ ok: false, code: 'NOT_FOUND', error: 'ไม่พบข้อมูลรายการติดต่อนี้' });
    }

    const inquiry = rows[0];
    const { senderName, subject, replyMessage } = validation.data;
    const finalSubject = mailer.sanitizeHeader(
      subject || `Re: [${inquiry.ticket_code}] ${inquiry.topic} — HSC Aviation`
    ).slice(0, 255);

    const mailResult = await mailer.sendStaffReply({
      inquiry,
      senderName,
      subject: finalSubject,
      replyMessage,
    });

    const replyId = await db.transaction(async (conn) => {
      const [replyInsert] = await conn.execute(
        `INSERT INTO inquiry_replies
          (inquiry_id, sender_name, subject, reply_message, resend_email_id, delivery_status, error_message)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          senderName,
          finalSubject,
          replyMessage,
          mailResult.id || null,
          mailResult.status,
          mailResult.error ? String(mailResult.error).slice(0, 1000) : null,
        ]
      );

      await conn.execute(
        `INSERT INTO email_logs
          (inquiry_id, email_type, recipient_email, subject, resend_email_id, status, error_message)
         VALUES (?, 'staff_reply', ?, ?, ?, ?, ?)`,
        [
          id,
          inquiry.email,
          finalSubject,
          mailResult.id || null,
          mailResult.status,
          mailResult.error ? String(mailResult.error).slice(0, 1000) : null,
        ]
      );

      if (mailResult.status === 'sent') {
        await conn.execute("UPDATE inquiries SET status = 'replied' WHERE id = ?", [id]);
      }

      return String(replyInsert.insertId);
    });
    invalidateCountsCache();

    auditLog.recordAuditEvent({
      action: 'INQUIRY_REPLIED',
      severity: 'info',
      actorEmail: req.admin?.email || null,
      targetType: 'inquiry',
      targetId: id,
      summary: `ส่งอีเมลตอบกลับ ${inquiry.ticket_code} ถึง ${inquiry.email} (สถานะ: ${mailResult.status})`,
      req,
    }).catch(() => {});

    const isFailed = mailResult.status === 'failed';
    return res.status(isFailed ? 502 : 201).json({
      ok: !isFailed,
      code: isFailed ? 'EMAIL_DELIVERY_FAILED' : 'REPLY_RECORDED',
      message:
        mailResult.status === 'sent'
          ? `ส่งอีเมลตอบกลับไปยัง ${inquiry.email} เรียบร้อยแล้ว`
          : mailResult.status === 'skipped'
          ? 'บันทึกคำตอบลงฐานข้อมูลแล้ว (ยังไม่ได้ส่งอีเมลเนื่องจากยังไม่ได้ตั้งค่า Gmail SMTP หรือ Resend)'
          : `บันทึกคำตอบแล้ว แต่ส่งอีเมลไม่สำเร็จ: ${mailResult.error}`,
      data: {
        reply_id: replyId,
        resend_email_id: mailResult.id,
        delivery_status: mailResult.status,
        error: mailResult.error,
      },
    });
  } catch (err) {
    console.error(`[${req.requestId || '-'}] POST /api/inquiries/:id/reply error:`, err.code || '', err.message);
    const mapped = mapDbError(err, 'ไม่สามารถส่งข้อความตอบกลับได้ในขณะนี้');
    return res.status(mapped.status).json({ ok: false, code: mapped.code, error: mapped.error });
  }
});

// ============================================================================
// ADMIN: Retry Sending a Failed / Skipped Reply via Resend
// ============================================================================
router.post('/:id/replies/:replyId/resend', requireAdmin, async (req, res) => {
  if (!ensureDbReady(res)) return;

  try {
    const id = parseId(req.params.id);
    const replyId = parseId(req.params.replyId);
    if (!id || !replyId) {
      return res.status(400).json({ ok: false, code: 'INVALID_ID', error: 'รหัสรายการไม่ถูกต้อง' });
    }

    const [inqRows, replyRows] = await Promise.all([
      db.query('SELECT * FROM inquiries WHERE id = ? LIMIT 1', [id]),
      db.query('SELECT * FROM inquiry_replies WHERE id = ? AND inquiry_id = ? LIMIT 1', [replyId, id]),
    ]);

    if (!inqRows.length || !replyRows.length) {
      return res.status(404).json({ ok: false, code: 'NOT_FOUND', error: 'ไม่พบข้อความตอบกลับที่ต้องการส่งซ้ำ' });
    }

    const inquiry = inqRows[0];
    const reply = replyRows[0];

    const mailResult = await mailer.sendStaffReply({
      inquiry,
      senderName: reply.sender_name,
      subject: reply.subject,
      replyMessage: reply.reply_message,
    });

    await db.transaction(async (conn) => {
      await conn.execute(
        `UPDATE inquiry_replies
         SET resend_email_id = ?, delivery_status = ?, error_message = ?
         WHERE id = ?`,
        [
          mailResult.id || null,
          mailResult.status,
          mailResult.error ? String(mailResult.error).slice(0, 1000) : null,
          replyId,
        ]
      );

      await conn.execute(
        `INSERT INTO email_logs
          (inquiry_id, email_type, recipient_email, subject, resend_email_id, status, error_message)
         VALUES (?, 'staff_reply', ?, ?, ?, ?, ?)`,
        [
          id,
          inquiry.email,
          reply.subject,
          mailResult.id || null,
          mailResult.status,
          mailResult.error ? String(mailResult.error).slice(0, 1000) : null,
        ]
      );

      if (mailResult.status === 'sent') {
        await conn.execute("UPDATE inquiries SET status = 'replied' WHERE id = ?", [id]);
      }
    });
    invalidateCountsCache();

    const isFailed = mailResult.status === 'failed';
    return res.status(isFailed ? 502 : 200).json({
      ok: !isFailed,
      message:
        mailResult.status === 'sent'
          ? `ส่งอีเมลซ้ำไปยัง ${inquiry.email} สำเร็จแล้ว`
          : mailResult.status === 'skipped'
          ? 'ยังไม่ได้ตั้งค่า Gmail SMTP หรือ Resend ใน backend/.env'
          : `ส่งอีเมลซ้ำไม่สำเร็จ: ${mailResult.error}`,
      data: {
        reply_id: replyId,
        resend_email_id: mailResult.id,
        delivery_status: mailResult.status,
        error: mailResult.error,
      },
    });
  } catch (err) {
    console.error(`[${req.requestId || '-'}] RESEND reply error:`, err.code || '', err.message);
    const mapped = mapDbError(err, 'ไม่สามารถส่งอีเมลซ้ำได้');
    return res.status(mapped.status).json({ ok: false, code: mapped.code, error: mapped.error });
  }
});

// ============================================================================
// ADMIN: Soft-Delete Inquiry (Move to Trash) & Restore from Trash
// ============================================================================
router.patch('/:id/trash', requireAdmin, async (req, res) => {
  if (!ensureDbReady(res)) return;

  try {
    const id = parseId(req.params.id);
    if (!id) {
      return res.status(400).json({ ok: false, code: 'INVALID_ID', error: 'รหัสรายการไม่ถูกต้อง' });
    }

    const result = await db.query('UPDATE inquiries SET deleted_at = CURRENT_TIMESTAMP WHERE id = ? AND deleted_at IS NULL', [id]);
    if (result.affectedRows === 0) {
      return res.status(404).json({ ok: false, code: 'NOT_FOUND', error: 'ไม่พบข้อมูลรายการติดต่อนี้หรืออยู่ในถังขยะแล้ว' });
    }
    invalidateCountsCache();

    auditLog.recordAuditEvent({
      action: 'INQUIRY_TRASHED',
      severity: 'warning',
      actorEmail: req.admin?.email || null,
      targetType: 'inquiry',
      targetId: id,
      summary: `ย้ายข้อความติดต่อ #${id} ลงถังขยะ`,
      req,
    }).catch(() => {});

    return res.json({ ok: true, message: 'ย้ายรายการลงถังขยะเรียบร้อยแล้ว', data: { id } });
  } catch (err) {
    console.error(`[${req.requestId || '-'}] PATCH /api/inquiries/:id/trash error:`, err.code || '', err.message);
    const mapped = mapDbError(err, 'ไม่สามารถย้ายรายการลงถังขยะได้');
    return res.status(mapped.status).json({ ok: false, code: mapped.code, error: mapped.error });
  }
});

router.patch('/:id/restore', requireAdmin, async (req, res) => {
  if (!ensureDbReady(res)) return;

  try {
    const id = parseId(req.params.id);
    if (!id) {
      return res.status(400).json({ ok: false, code: 'INVALID_ID', error: 'รหัสรายการไม่ถูกต้อง' });
    }

    const result = await db.query('UPDATE inquiries SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL', [id]);
    if (result.affectedRows === 0) {
      return res.status(404).json({ ok: false, code: 'NOT_FOUND', error: 'ไม่พบรายการในถังขยะ' });
    }
    invalidateCountsCache();

    auditLog.recordAuditEvent({
      action: 'INQUIRY_RESTORED',
      severity: 'info',
      actorEmail: req.admin?.email || null,
      targetType: 'inquiry',
      targetId: id,
      summary: `กู้คืนข้อความติดต่อ #${id} ออกจากถังขยะ`,
      req,
    }).catch(() => {});

    return res.json({ ok: true, message: 'กู้คืนรายการออกจากถังขยะเรียบร้อยแล้ว', data: { id } });
  } catch (err) {
    console.error(`[${req.requestId || '-'}] PATCH /api/inquiries/:id/restore error:`, err.code || '', err.message);
    const mapped = mapDbError(err, 'ไม่สามารถกู้คืนรายการได้');
    return res.status(mapped.status).json({ ok: false, code: mapped.code, error: mapped.error });
  }
});

// ============================================================================
// ADMIN: Permanently Delete Inquiry (Cascades replies via FK)
// ============================================================================
router.delete('/:id', requireAdmin, async (req, res) => {
  if (!ensureDbReady(res)) return;

  try {
    const id = parseId(req.params.id);
    if (!id) {
      return res.status(400).json({ ok: false, code: 'INVALID_ID', error: 'รหัสรายการไม่ถูกต้อง' });
    }

    const result = await db.query('DELETE FROM inquiries WHERE id = ?', [id]);
    if (result.affectedRows === 0) {
      return res.status(404).json({ ok: false, code: 'NOT_FOUND', error: 'ไม่พบข้อมูลรายการติดต่อนี้' });
    }
    invalidateCountsCache();

    auditLog.recordAuditEvent({
      action: 'INQUIRY_DELETED',
      severity: 'warning',
      actorEmail: req.admin?.email || null,
      targetType: 'inquiry',
      targetId: id,
      summary: `ลบข้อความติดต่อ #${id} ออกจากฐานข้อมูลอย่างถาวร`,
      req,
    }).catch(() => {});

    return res.json({ ok: true, message: 'ลบรายการติดต่ออย่างถาวรเรียบร้อยแล้ว', data: { id } });
  } catch (err) {
    console.error(`[${req.requestId || '-'}] DELETE /api/inquiries/:id error:`, err.code || '', err.message);
    const mapped = mapDbError(err, 'ไม่สามารถลบรายการติดต่อได้');
    return res.status(mapped.status).json({ ok: false, code: mapped.code, error: mapped.error });
  }
});

module.exports = router;
