/**
 * HSC Aviation — High-Availability Node.js / Express Production Server
 * - Brotli/Gzip native compression (70–82% bandwidth reduction)
 * - Tiered Cache-Control headers (immutable images, revalidated CSS/JS, no-store API)
 * - Socket Slowloris timeouts, EmailQueue graceful draining & TiDB pool shutdown
 * - Process-level unhandledRejection / uncaughtException safety guards
 */

const crypto = require('crypto');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const db = require('./config/db');
const mailer = require('./config/mailer');
const emailQueue = require('./services/emailQueue');
const { compressionMiddleware } = require('./middleware/compression');
const { isAdminConfigured, isDefaultAdminKey } = require('./middleware/adminAuth');
const authRouter = require('./routes/auth');
const inquiriesRouter = require('./routes/inquiries');
const analyticsRouter = require('./routes/analytics');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const NODE_ENV = process.env.NODE_ENV || 'development';
const FRONTEND_DIR = path.resolve(__dirname, '../frontend');

app.set('trust proxy', 1);
app.disable('x-powered-by');

// Request ID + API Latency Logging
app.use((req, res, next) => {
  const reqId = req.headers['x-request-id'] || crypto.randomBytes(6).toString('hex');
  req.requestId = String(reqId);
  res.setHeader('X-Request-Id', req.requestId);

  if (req.path.startsWith('/api')) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    const start = Date.now();
    res.on('finish', () => {
      const ms = Date.now() - start;
      console.log(
        `[${new Date().toISOString()}] [${req.requestId}] ${req.method} ${req.originalUrl} -> ${res.statusCode} (${ms}ms)`
      );
    });
  }
  next();
});

// Native Brotli / Gzip response compression
app.use(compressionMiddleware);

// Security headers
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
  })
);

// CORS policy (allows explicit CORS_ORIGINS, Render's RENDER_EXTERNAL_URL, same-host requests, and dev file://)
const allowedOrigins = (process.env.CORS_ORIGINS || '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

if (process.env.RENDER_EXTERNAL_URL) {
  allowedOrigins.push(process.env.RENDER_EXTERNAL_URL.trim().replace(/\/$/, ''));
}

app.use((req, res, next) => {
  const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
  return cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes('*') || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      if (NODE_ENV !== 'production' && origin === 'null') {
        return callback(null, true);
      }
      // Always allow true same-host browser requests (works seamlessly on *.onrender.com & custom domains)
      try {
        const originHost = new URL(origin).host.toLowerCase();
        if (hostHeader && originHost === hostHeader) {
          return callback(null, true);
        }
      } catch {}

      const err = new Error('Origin not allowed by CORS policy');
      err.status = 403;
      err.code = 'CORS_FORBIDDEN';
      return callback(err);
    },
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Admin-Key', 'X-Request-Id', 'X-Idempotency-Key'],
    exposedHeaders: ['X-Request-Id', 'X-RateLimit-Limit', 'X-RateLimit-Remaining', 'X-Idempotent-Replay'],
    credentials: true,
    maxAge: 600,
  })(req, res, next);
});

app.use(express.json({ limit: '512kb' }));
app.use(express.urlencoded({ extended: true, limit: '512kb' }));

// ============================================================================
// Health & Performance Diagnostics Endpoint
// ============================================================================
app.get('/api/health', async (req, res) => {
  const forceCheck = req.query.fresh === '1';
  const dbStatus = await db.testConnection({ force: forceCheck });
  const mem = process.memoryUsage();

  res.json({
    ok: true,
    service: 'HSC Aviation Backend API',
    env: NODE_ENV,
    uptimeSeconds: Math.floor(process.uptime()),
    memoryMB: {
      rss: Math.round(mem.rss / 1024 / 1024),
      heapUsed: Math.round(mem.heapUsed / 1024 / 1024),
    },
    timestamp: new Date().toISOString(),
    database: dbStatus,
    resend: {
      provider: mailer.getEmailProvider(),
      configured: mailer.isEmailConfigured(),
      smtpConfigured: mailer.isSmtpConfigured(),
      resendConfigured: mailer.isResendConfigured(),
      from: mailer.getFromEmail(),
      adminNotifyEmail: process.env.ADMIN_NOTIFY_EMAIL || 'hscaviation@gmail.com',
      queue: emailQueue.getStats(),
    },
    adminAuth: {
      configured: isAdminConfigured(),
      usingDefaultPlaceholder: isDefaultAdminKey(),
    },
    adminAuthConfigured: isAdminConfigured(),
  });
});

// ============================================================================
// API Routes
// ============================================================================
app.use('/api/auth', authRouter);
app.use('/api/inquiries', inquiriesRouter);
app.use('/api/analytics', analyticsRouter);

app.use('/api', (req, res) => {
  res.status(404).json({
    ok: false,
    code: 'NOT_FOUND',
    error: 'API endpoint not found',
  });
});

// ============================================================================
// Static Frontend Serving with Tiered Cache-Control Headers
// ============================================================================
app.use((req, res, next) => {
  const blocked = /^\/(backend|database|node_modules|\.git|\.env)/i;
  if (blocked.test(req.path)) {
    return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'Forbidden' });
  }
  return next();
});

// Redirect /index.html -> / for clean canonical homepage URL
app.get('/index.html', (req, res) => {
  const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
  return res.redirect(301, `/${qs}`);
});

app.use(
  express.static(FRONTEND_DIR, {
    extensions: ['html'],
    dotfiles: 'ignore',
    etag: true,
    lastModified: true,
    setHeaders(res, filePath) {
      if (/\.(jpg|jpeg|png|webp|svg|ico)$/i.test(filePath)) {
        res.setHeader('Cache-Control', 'public, max-age=604800, stale-while-revalidate=86400');
      } else if (/\.(css|js|xml|txt)$/i.test(filePath)) {
        res.setHeader('Cache-Control', 'public, max-age=3600, must-revalidate');
      } else if (/\.html$/i.test(filePath)) {
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  })
);

// ============================================================================
// Global Error Handler
// ============================================================================
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({
      ok: false,
      code: 'INVALID_JSON',
      error: 'รูปแบบข้อมูล JSON ที่ส่งมาไม่ถูกต้อง',
    });
  }
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({
      ok: false,
      code: 'PAYLOAD_TOO_LARGE',
      error: 'ขนาดข้อมูลที่ส่งมามีขนาดใหญ่เกินกำหนด',
    });
  }
  const status = err.status || 500;
  console.error(`[${req.requestId || '-'}] Unhandled error (${status}):`, err.message);
  return res.status(status).json({
    ok: false,
    code: err.code || 'INTERNAL_ERROR',
    error: status === 500 && NODE_ENV === 'production' ? 'Internal Server Error' : err.message,
  });
});

// ============================================================================
// Server Lifecycle, Socket Timeouts & Graceful Shutdown
// ============================================================================
let server = null;
let isShuttingDown = false;

if (require.main === module) {
  const HOST = process.env.HOST || '0.0.0.0';
  server = app.listen(PORT, HOST, () => {
    console.log(`\n✈️  HSC Aviation Server running on http://${HOST}:${PORT}`);
    console.log(`   • Website:         http://localhost:${PORT}/`);
    console.log(`   • Contact Form:    http://localhost:${PORT}/contact.html`);
    console.log(`   • Admin Dashboard: http://localhost:${PORT}/admin.html`);
    console.log(`   • Health Check:    http://localhost:${PORT}/api/health\n`);
  });

  // Protect against Slowloris & proxy keep-alive races (ALB / Nginx / Cloudflare)
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;
  server.requestTimeout = 30000;

  async function shutdown(signal) {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`\n🛑 Received ${signal}. Draining HTTP, email queue, and TiDB pool...`);

    const forceExit = setTimeout(() => {
      console.error('❌ Forced exit after shutdown timeout.');
      process.exit(1);
    }, 10000);
    if (forceExit.unref) forceExit.unref();

    server.close(async () => {
      try {
        await emailQueue.drain(5000);
        await db.closePool();
        console.log('✅ Graceful shutdown complete.');
        process.exit(0);
      } catch (err) {
        console.error('❌ Shutdown error:', err.message);
        process.exit(1);
      }
    });
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  process.on('unhandledRejection', (reason) => {
    console.error('⚠️  Unhandled Promise Rejection:', reason);
  });

  process.on('uncaughtException', (err) => {
    console.error('💥 Uncaught Exception:', err);
    shutdown('uncaughtException');
  });
}

module.exports = app;
