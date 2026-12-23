/**
 * HSC Aviation — Dual-Provider Production Email Service (Gmail SMTP + Resend API)
 * - Supports EMAIL_PROVIDER=smtp (Gmail App Password / custom SMTP) OR EMAIL_PROVIDER=resend
 * - Automatically strips spaces from Gmail App Passwords (e.g. "xxxx xxxx xxxx xxxx")
 * - Header CRLF injection sanitization
 * - Sends BOTH HTML & plain-text (multipart/alternative) for high inbox deliverability
 * - 12-second timeout + 1 automatic retry on transient network/5xx errors
 */

const { Resend } = require('resend');
let nodemailer = null;
try {
  nodemailer = require('nodemailer');
} catch {
  nodemailer = null;
}

const EMAIL_TIMEOUT_MS = Number(process.env.EMAIL_TIMEOUT_MS || 12000);
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

let cachedResendClient = null;
let cachedResendKey = null;
let cachedSmtpTransporter = null;
let cachedSmtpSig = null;

function getEmailProvider() {
  const explicit = (process.env.EMAIL_PROVIDER || '').trim().toLowerCase();
  if (explicit === 'smtp' || explicit === 'resend') return explicit;
  if (isSmtpConfigured()) return 'smtp';
  return 'resend';
}

function isSmtpConfigured() {
  const host = (process.env.SMTP_HOST || '').trim();
  const user = (process.env.SMTP_USER || '').trim();
  const pass = (process.env.SMTP_PASS || '').replace(/\s+/g, '').trim();
  return Boolean(nodemailer && host && user && pass);
}

function isResendConfigured() {
  const key = (process.env.RESEND_API_KEY || '').trim();
  return Boolean(key && key.startsWith('re_') && !key.includes('xxxx'));
}

function isEmailConfigured() {
  const provider = getEmailProvider();
  return provider === 'smtp' ? isSmtpConfigured() : isResendConfigured();
}

function getFromEmail() {
  const provider = getEmailProvider();
  if (provider === 'smtp') {
    const smtpUser = (process.env.SMTP_USER || 'hscaviation@gmail.com').trim();
    return sanitizeHeader(process.env.EMAIL_FROM || `HSC Aviation <${smtpUser}>`);
  }
  return sanitizeHeader(
    process.env.RESEND_FROM_EMAIL || process.env.EMAIL_FROM || 'HSC Aviation <onboarding@resend.dev>'
  );
}

function getResendClient() {
  if (!isResendConfigured()) return null;
  const key = process.env.RESEND_API_KEY.trim();
  if (!cachedResendClient || cachedResendKey !== key) {
    cachedResendClient = new Resend(key);
    cachedResendKey = key;
  }
  return cachedResendClient;
}

function getSmtpTransporter() {
  if (!isSmtpConfigured()) return null;
  const host = process.env.SMTP_HOST.trim();
  const port = Number(process.env.SMTP_PORT || 465);
  const secure =
    process.env.SMTP_SECURE !== undefined
      ? String(process.env.SMTP_SECURE).toLowerCase() === 'true'
      : port === 465;
  const user = process.env.SMTP_USER.trim();
  // Gmail App Passwords are often copied with spaces ("xxxx xxxx xxxx xxxx") -> strip spaces safely
  const pass = process.env.SMTP_PASS.replace(/\s+/g, '').trim();
  const sig = `${host}:${port}:${secure}:${user}:${pass.length}`;

  if (!cachedSmtpTransporter || cachedSmtpSig !== sig) {
    cachedSmtpTransporter = nodemailer.createTransport({
      host,
      port,
      secure,
      pool: true,
      maxConnections: 3,
      maxMessages: 50,
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
      auth: { user, pass },
    });
    cachedSmtpSig = sig;
  }
  return cachedSmtpTransporter;
}

function sanitizeHeader(str) {
  return String(str || '').replace(/[\r\n]+/g, ' ').trim();
}

function parseEmailList(input) {
  const rawList = Array.isArray(input) ? input : String(input || '').split(',');
  const seen = new Set();
  const valid = [];
  for (const item of rawList) {
    const cleaned = sanitizeHeader(item);
    if (!cleaned) continue;
    if (EMAIL_REGEX.test(cleaned)) {
      const lower = cleaned.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        valid.push(cleaned);
      }
    }
  }
  return valid;
}

function getAdminNotifyEmails() {
  const list = parseEmailList(process.env.ADMIN_NOTIFY_EMAIL || 'hscaviation@gmail.com');
  return list.length ? list : ['hscaviation@gmail.com'];
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function nl2br(str) {
  return escapeHtml(str).replace(/\r?\n/g, '<br />');
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Email delivery timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function buildEmailLayout({ preheader, badge, title, bodyHtml, footerNote }) {
  return `<!DOCTYPE html>
<html lang="th">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F6F9;font-family:'Segoe UI',Tahoma,Arial,sans-serif;color:#111B2B;">
  <span style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(preheader || title)}</span>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F4F6F9;padding:28px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:620px;background-color:#FFFFFF;border:1px solid #DDE3EC;border-radius:10px;overflow:hidden;">
          <tr>
            <td style="background-color:#0F2544;border-top:4px solid #005EA8;padding:24px 30px;">
              <div style="font-size:11px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;color:#60B9FA;margin-bottom:6px;">
                ${escapeHtml(badge || 'HSC AVIATION')}
              </div>
              <div style="font-size:20px;font-weight:800;color:#FFFFFF;line-height:1.3;">
                ${escapeHtml(title)}
              </div>
            </td>
          </tr>
          <!-- Content -->
          <tr>
            <td style="padding:28px 30px;font-size:15px;line-height:1.75;color:#273447;">
              ${bodyHtml}
            </td>
          </tr>
          <tr>
            <td style="background-color:#F7F8FA;border-top:1px solid #E2E7EE;padding:20px 30px;font-size:12.5px;line-height:1.65;color:#64748B;">
              <strong style="color:#0F2544;">HSC Aviation — Global Leadership in Aviation Safety</strong><br />
              129 ซอยเขมาเนรมิตร ถนนประชาราษฏร์ สาย 1 , แขวงบางซื่อ , เขตบางซื่อ, กรุงเทพ 10800<br />
              Tel: 082-7961799, 082-7961834 · Email: hscaviation@gmail.com
              ${footerNote ? `<div style="margin-top:8px;color:#7E8FA6;">${escapeHtml(footerNote)}</div>` : ''}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

async function sendViaSmtp({ from, toList, subject, html, text, replyToList }) {
  const transporter = getSmtpTransporter();
  if (!transporter) {
    return {
      status: 'skipped',
      id: null,
      error: 'SMTP credentials not configured in backend/.env',
    };
  }

  let lastError = null;
  for (let attempt = 0; attempt <= 1; attempt++) {
    try {
      const mailOptions = { from, to: toList, subject, html, text };
      if (replyToList && replyToList.length) {
        mailOptions.replyTo = replyToList.length === 1 ? replyToList[0] : replyToList;
      }

      const info = await withTimeout(transporter.sendMail(mailOptions), EMAIL_TIMEOUT_MS);
      return {
        status: 'sent',
        id: info?.messageId || null,
        error: null,
      };
    } catch (err) {
      lastError = err.message;
      // Do not retry auth failures (535)
      if (err.responseCode === 535 || err.code === 'EAUTH') break;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 450));
    }
  }

  return {
    status: 'failed',
    id: null,
    error: lastError || 'SMTP delivery error',
  };
}

async function sendViaResend({ from, toList, subject, html, text, replyToList }) {
  const client = getResendClient();
  if (!client) {
    return {
      status: 'skipped',
      id: null,
      error: 'RESEND_API_KEY is not configured in backend/.env',
    };
  }

  const sandboxRedirect = sanitizeHeader(process.env.EMAIL_SANDBOX_REDIRECT_TO || '');
  const isSandboxFrom = /@resend\.dev\b/i.test(from);

  let finalRecipients = toList;
  let finalSubject = subject;
  let finalHtml = html;
  let finalText = text;

  const needsRedirect =
    isSandboxFrom &&
    sandboxRedirect &&
    EMAIL_REGEX.test(sandboxRedirect) &&
    toList.some((r) => r.toLowerCase() !== sandboxRedirect.toLowerCase());

  if (needsRedirect) {
    const origDisplay = toList.join(', ');
    finalRecipients = [sandboxRedirect];
    finalSubject = sanitizeHeader(`[SANDBOX → ${origDisplay}] ${subject}`).slice(0, 255);
    finalText = `[SANDBOX REDIRECT: Original recipient was ${origDisplay}]\n\n${text}`;
    finalHtml = html.replace(
      '<!-- Content -->',
      `<tr><td style="background-color:#FFFBEB;border-bottom:1px solid #FDE68A;padding:10px 30px;font-size:12px;color:#92400E;"><strong>Sandbox Mode:</strong> อีเมลนี้ถูก Redirect มายัง ${escapeHtml(sandboxRedirect)} (ผู้รับจริง: ${escapeHtml(origDisplay)})</td></tr><!-- Content -->`
    );
  }

  const payload = {
    from,
    to: finalRecipients,
    subject: finalSubject,
    html: finalHtml,
    text: finalText,
  };
  if (replyToList && replyToList.length) {
    payload.replyTo = replyToList.length === 1 ? replyToList[0] : replyToList;
  }

  let lastError = null;
  for (let attempt = 0; attempt <= 1; attempt++) {
    try {
      const { data, error } = await withTimeout(client.emails.send(payload), EMAIL_TIMEOUT_MS);
      if (!error) {
        return {
          status: 'sent',
          id: data?.id || null,
          error: null,
        };
      }
      lastError = error.message || JSON.stringify(error);
      const statusCode = Number(error.statusCode || 0);
      if (statusCode >= 400 && statusCode < 500 && statusCode !== 429) break;
    } catch (err) {
      lastError = err.message;
    }
    if (attempt === 0) await new Promise((r) => setTimeout(r, 400));
  }

  return {
    status: 'failed',
    id: null,
    error: lastError || 'Unknown Resend delivery error',
  };
}

async function sendEmailSafe({ to, subject, html, text, replyTo }) {
  const toList = parseEmailList(to);
  if (!toList.length) {
    return {
      status: 'failed',
      id: null,
      error: `Invalid recipient email address: ${sanitizeHeader(Array.isArray(to) ? to.join(', ') : to)}`,
    };
  }

  const from = getFromEmail();
  const cleanSubject = sanitizeHeader(subject).slice(0, 255);
  const cleanText = text || cleanSubject;
  const replyToList = parseEmailList(replyTo);

  const provider = getEmailProvider();
  if (provider === 'smtp') {
    return sendViaSmtp({
      from,
      toList,
      subject: cleanSubject,
      html,
      text: cleanText,
      replyToList,
    });
  }

  return sendViaResend({
    from,
    toList,
    subject: cleanSubject,
    html,
    text: cleanText,
    replyToList,
  });
}

async function verifySmtpConnection() {
  const transporter = getSmtpTransporter();
  if (!transporter) return { configured: false, verified: false };
  try {
    await withTimeout(transporter.verify(), 10000);
    return { configured: true, verified: true };
  } catch (err) {
    return { configured: true, verified: false, error: err.message };
  }
}

async function sendCustomerConfirmation(inquiry) {
  const subject = sanitizeHeader(`[${inquiry.ticket_code}] ยืนยันการรับข้อความติดต่อ — HSC Aviation`);
  const html = buildEmailLayout({
    preheader: `HSC Aviation ได้รับข้อความของท่านเรียบร้อยแล้ว รหัสอ้างอิง ${inquiry.ticket_code}`,
    badge: `INQUIRY RECEIVED · ${inquiry.ticket_code}`,
    title: 'ขอบคุณที่ติดต่อ HSC Aviation',
    bodyHtml: `
      <p style="margin:0 0 14px;">เรียน คุณ <strong>${escapeHtml(inquiry.full_name)}</strong>${inquiry.organization ? ` (${escapeHtml(inquiry.organization)})` : ''},</p>
      <p style="margin:0 0 18px;">
        ทีมงาน <strong>HSC Aviation</strong> ได้รับข้อมูลการติดต่อของท่านเรียบร้อยแล้ว ทีมที่ปรึกษาของเราจะตรวจสอบรายละเอียดและติดต่อกลับไปยังท่านโดยเร็วที่สุด
      </p>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F7F8FA;border:1px solid #E2E7EE;border-radius:8px;margin-bottom:18px;">
        <tr>
          <td style="padding:16px 20px;font-size:14px;">
            <div style="margin-bottom:6px;"><strong>รหัสอ้างอิง:</strong> <span style="color:#005EA8;font-family:monospace;">${escapeHtml(inquiry.ticket_code)}</span></div>
            <div style="margin-bottom:6px;"><strong>หัวข้อการติดต่อ:</strong> ${escapeHtml(inquiry.topic)}</div>
            <div style="margin-bottom:6px;"><strong>เบอร์โทรศัพท์:</strong> ${escapeHtml(inquiry.phone)}</div>
            <div style="margin-top:10px;padding-top:10px;border-top:1px solid #E2E7EE;">
              <strong>ข้อความของท่าน:</strong><br />
              <div style="margin-top:6px;color:#3E4C60;">${nl2br(inquiry.message)}</div>
            </div>
          </td>
        </tr>
      </table>
      <p style="margin:0;">หากต้องการติดต่อเร่งด่วน สามารถโทรสอบถามได้ที่ <strong>082-7961799</strong> หรือ <strong>082-7961834</strong></p>
    `,
    footerNote: 'อีเมลนี้ส่งโดยอัตโนมัติเพื่อยืนยันการรับข้อมูลจากเว็บไซต์ HSC Aviation',
  });

  const text = [
    `เรียน คุณ ${inquiry.full_name}${inquiry.organization ? ` (${inquiry.organization})` : ''}`,
    '',
    'ทีมงาน HSC Aviation ได้รับข้อมูลการติดต่อของท่านเรียบร้อยแล้ว',
    `รหัสอ้างอิง: ${inquiry.ticket_code}`,
    `หัวข้อการติดต่อ: ${inquiry.topic}`,
    `เบอร์โทรศัพท์: ${inquiry.phone}`,
    '',
    'ข้อความของท่าน:',
    inquiry.message,
    '',
    'หากต้องการติดต่อเร่งด่วน โทร: 082-7961799, 082-7961834',
    'HSC Aviation',
  ].join('\n');

  return sendEmailSafe({
    to: inquiry.email,
    subject,
    html,
    text,
    replyTo: getAdminNotifyEmails(),
  });
}

async function sendAdminNotification(inquiry) {
  const adminEmails = getAdminNotifyEmails();
  const subject = sanitizeHeader(`[New Inquiry ${inquiry.ticket_code}] ${inquiry.topic} — ${inquiry.full_name}`);
  const html = buildEmailLayout({
    preheader: `มีลูกค้าติดต่อใหม่จาก ${inquiry.full_name} (${inquiry.organization || 'ไม่ระบุหน่วยงาน'})`,
    badge: `NEW CUSTOMER INQUIRY · ${inquiry.ticket_code}`,
    title: 'มีข้อความติดต่อลูกค้าใหม่',
    bodyHtml: `
      <p style="margin:0 0 16px;">มีข้อมูลลูกค้าติดต่อเข้ามาใหม่ผ่านหน้าเว็บไซต์ <strong>HSC Aviation</strong> รายละเอียดดังนี้:</p>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F7F8FA;border:1px solid #E2E7EE;border-radius:8px;margin-bottom:18px;">
        <tr>
          <td style="padding:16px 20px;font-size:14px;">
            <div style="margin-bottom:6px;"><strong>รหัสอ้างอิง:</strong> <span style="color:#005EA8;font-family:monospace;">${escapeHtml(inquiry.ticket_code)}</span></div>
            <div style="margin-bottom:6px;"><strong>ชื่อผู้ติดต่อ:</strong> ${escapeHtml(inquiry.full_name)}</div>
            <div style="margin-bottom:6px;"><strong>หน่วยงาน/องค์กร:</strong> ${escapeHtml(inquiry.organization || '-')}</div>
            <div style="margin-bottom:6px;"><strong>อีเมล:</strong> <a href="mailto:${escapeHtml(inquiry.email)}" style="color:#005EA8;">${escapeHtml(inquiry.email)}</a></div>
            <div style="margin-bottom:6px;"><strong>เบอร์โทรศัพท์:</strong> ${escapeHtml(inquiry.phone)}</div>
            <div style="margin-bottom:6px;"><strong>หัวข้อที่สนใจ:</strong> ${escapeHtml(inquiry.topic)}</div>
            <div style="margin-top:10px;padding-top:10px;border-top:1px solid #E2E7EE;">
              <strong>รายละเอียดข้อความ:</strong><br />
              <div style="margin-top:6px;color:#3E4C60;">${nl2br(inquiry.message)}</div>
            </div>
          </td>
        </tr>
      </table>
      <p style="margin:0;font-size:14px;color:#3E4C60;">
        ท่านสามารถตอบกลับอีเมลฉบับนี้ได้ทันที หรือเข้าสู่หน้า <strong>Admin Dashboard (admin.html)</strong> เพื่อส่งคำตอบและบันทึกประวัติในฐานข้อมูล TiDB
      </p>
    `,
  });

  const text = [
    `มีข้อความติดต่อลูกค้าใหม่ (${inquiry.ticket_code})`,
    `ชื่อ: ${inquiry.full_name}`,
    `หน่วยงาน: ${inquiry.organization || '-'}`,
    `อีเมล: ${inquiry.email}`,
    `โทรศัพท์: ${inquiry.phone}`,
    `หัวข้อ: ${inquiry.topic}`,
    '',
    'ข้อความ:',
    inquiry.message,
  ].join('\n');

  return sendEmailSafe({
    to: adminEmails,
    subject,
    html,
    text,
    replyTo: inquiry.email,
  });
}

async function sendStaffReply({ inquiry, senderName, subject, replyMessage }) {
  const cleanSender = sanitizeHeader(senderName || 'ทีมงาน HSC Aviation');
  const finalSubject = sanitizeHeader(
    subject || `Re: [${inquiry.ticket_code}] ${inquiry.topic} — HSC Aviation`
  );

  const html = buildEmailLayout({
    preheader: `คำตอบจากทีมงาน HSC Aviation สำหรับรหัสอ้างอิง ${inquiry.ticket_code}`,
    badge: `OFFICIAL RESPONSE · ${inquiry.ticket_code}`,
    title: finalSubject,
    bodyHtml: `
      <p style="margin:0 0 14px;">เรียน คุณ <strong>${escapeHtml(inquiry.full_name)}</strong>,</p>
      <div style="margin:0 0 22px;font-size:15px;color:#111B2B;line-height:1.8;">
        ${nl2br(replyMessage)}
      </div>
      <p style="margin:0 0 20px;">
        ขอแสดงความนับถือ,<br />
        <strong>${escapeHtml(cleanSender)}</strong>
      </p>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F7F8FA;border-left:3px solid #005EA8;border-radius:4px;">
        <tr>
          <td style="padding:12px 16px;font-size:13px;color:#64748B;">
            <strong>อ้างอิงข้อความเดิม (${escapeHtml(inquiry.ticket_code)} — ${escapeHtml(inquiry.topic)}):</strong><br />
            <div style="margin-top:6px;">${nl2br(inquiry.message)}</div>
          </td>
        </tr>
      </table>
    `,
  });

  const text = [
    `เรียน คุณ ${inquiry.full_name},`,
    '',
    replyMessage,
    '',
    'ขอแสดงความนับถือ,',
    cleanSender,
    'HSC Aviation (Tel: 082-7961799, 082-7961834)',
    '',
    `--- อ้างอิงข้อความเดิม (${inquiry.ticket_code}) ---`,
    inquiry.message,
  ].join('\n');

  return sendEmailSafe({
    to: inquiry.email,
    subject: finalSubject,
    html,
    text,
    replyTo: getAdminNotifyEmails(),
  });
}

module.exports = {
  getEmailProvider,
  getFromEmail,
  getAdminNotifyEmails,
  parseEmailList,
  isSmtpConfigured,
  isResendConfigured,
  isEmailConfigured,
  verifySmtpConnection,
  sanitizeHeader,
  sendCustomerConfirmation,
  sendAdminNotification,
  sendStaffReply,
};
