/**
 * HSC Aviation — First-Party PDPA Website Analytics, Bot Shield & Security Audit API
 * Timezone Reference: Asia/Bangkok (UTC+7), Monday-start weeks
 *
 * Public:
 *   POST /api/analytics/collect          Collect pageview, engagement update, or RUM JS error (with Bot Shield)
 *
 * Admin (Authorization: Bearer <ADMIN_API_KEY>):
 *   GET  /api/analytics/overview         Full dashboard payload (periods, engagement, chart, heatmap, top pages, realtime)
 *   GET  /api/analytics/export           Download filtered analytics as UTF-8 BOM CSV or JSON
 *   GET  /api/analytics/security         Bot Shield logs, RUM JS error logs, recent Resend email_logs & system audit
 */

const crypto = require('crypto');
const express = require('express');
const db = require('../config/db');
const mailer = require('../config/mailer');
const emailQueue = require('../services/emailQueue');
const auditLog = require('../services/auditLog');
const { requireAdmin, isDefaultAdminKey } = require('../middleware/adminAuth');
const { createRateLimiter } = require('../middleware/rateLimit');

const router = express.Router();

const collectLimiter = createRateLimiter({ windowMs: 60 * 1000, maxRequests: 120 });

const BKK_OFFSET_MS = 7 * 60 * 60 * 1000;
const TH_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const TH_DAYS_MON_FIRST = ['จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.', 'อา.'];

const BOT_UA_REGEX =
  /(bot|crawler|spider|slurp|bingpreview|facebookexternalhit|whatsapp|telegrambot|discordbot|curl|wget|python-requests|httpclient|axios|go-http-client|headlesschrome|puppeteer|playwright|lighthouse|ahrefs|semrush|mj12bot|dotbot|bytespider|gptbot|claudebot|scrapy|phantomjs)/i;

const VALID_DEVICES = new Set(['desktop', 'mobile', 'tablet']);
const VALID_ACTIONS = new Set(['course_view', 'contact_submit', 'phone_click', 'email_click', 'social_click', 'copy_action']);
const HASH_SALT = process.env.ADMIN_API_KEY || 'hsc-aviation-pdpa-salt-2026';

// Short-TTL overview cache (5s) for smooth 10-second live polling without hammering TiDB
const overviewCache = new Map();
const OVERVIEW_CACHE_TTL_MS = 5000;

function invalidateOverviewCache() {
  overviewCache.clear();
}

function sha256(val) {
  return crypto.createHash('sha256').update(`${HASH_SALT}:${val}`).digest('hex');
}

function detectDevice(ua, viewportWidth) {
  const s = String(ua || '').toLowerCase();
  if (/ipad|tablet|playbook|silk|(android(?!.*mobile))/i.test(s)) return 'tablet';
  if (/mobi|iphone|ipod|android.*mobile|windows phone/i.test(s)) return 'mobile';
  const w = Number(viewportWidth) || 0;
  if (w > 0 && w <= 640) return 'mobile';
  if (w > 640 && w <= 1024) return 'tablet';
  return 'desktop';
}

function detectBrowser(ua) {
  const s = String(ua || '');
  if (/LINE\//i.test(s)) return 'LINE In-App';
  if (/FBAN|FBAV|FB_IAB/i.test(s)) return 'Facebook In-App';
  if (/Edg\//i.test(s)) return 'Edge';
  if (/OPR\/|Opera/i.test(s)) return 'Opera';
  if (/Chrome\//i.test(s) && !/Chromium/i.test(s)) return 'Chrome';
  if (/Safari\//i.test(s) && !/Chrome\//i.test(s)) return 'Safari';
  if (/Firefox\//i.test(s)) return 'Firefox';
  return 'Other';
}

function detectOS(ua) {
  const s = String(ua || '');
  if (/Windows/i.test(s)) return 'Windows';
  if (/iPhone|iPad|iPod/i.test(s)) return 'iOS / iPadOS';
  if (/Mac OS X|Macintosh/i.test(s)) return 'macOS';
  if (/Android/i.test(s)) return 'Android';
  if (/Linux/i.test(s)) return 'Linux';
  return 'Other';
}

function normalizePagePath(raw) {
  let p = String(raw || '/').trim().split('?')[0].split('#')[0];
  if (!p.startsWith('/')) p = '/' + p;
  if (p === '/index.html' || p === '/home' || p === '') p = '/';
  return p.slice(0, 255);
}

function normalizeReferrer(raw) {
  const r = String(raw || '').trim();
  if (!r) return 'Direct';
  try {
    const u = new URL(r);
    if (/hscaviation\.com|localhost|127\.0\.0\.1/i.test(u.hostname)) return 'Internal / Direct';
    return u.hostname.replace(/^www\./, '').slice(0, 120);
  } catch {
    return r.slice(0, 120);
  }
}

// ============================================================================
// Asia/Bangkok (UTC+7) Date & Period Helpers (Monday-start weeks)
// ============================================================================
function toBkkParts(utcDate) {
  const shifted = new Date(utcDate.getTime() + BKK_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth(); // 0-11
  const day = shifted.getUTCDate(); // 1-31
  const hour = shifted.getUTCHours(); // 0-23
  // Convert Sun=0..Sat=6 -> Mon=0..Sun=6
  const monDayIdx = (shifted.getUTCDay() + 6) % 7;
  return { year, month, day, hour, monDayIdx, shifted };
}

function bkkMidnightUtc(year, month, day) {
  return new Date(Date.UTC(year, month, day, 0, 0, 0) - BKK_OFFSET_MS);
}

function toMysqlUtc(date) {
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

function formatBkkYmd(year, month, day) {
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function formatThaiShortDate(year, month, day) {
  return `${day} ${TH_MONTHS[month]}`;
}

function calcDelta(current, previous) {
  if (previous === 0) {
    if (current === 0) return 0;
    return 100;
  }
  return Math.round(((current - previous) / previous) * 100);
}

function getPeriodBounds(now = new Date()) {
  const p = toBkkParts(now);

  // Today (BKK)
  const todayStart = bkkMidnightUtc(p.year, p.month, p.day);
  const tomorrowStart = bkkMidnightUtc(p.year, p.month, p.day + 1);
  const yesterdayStart = bkkMidnightUtc(p.year, p.month, p.day - 1);

  // This Week (Monday 00:00 BKK -> Next Monday 00:00 BKK)
  const weekStart = bkkMidnightUtc(p.year, p.month, p.day - p.monDayIdx);
  const weekEndDisplay = toBkkParts(bkkMidnightUtc(p.year, p.month, p.day - p.monDayIdx + 6));
  const weekStartDisplay = toBkkParts(weekStart);
  const nextWeekStart = bkkMidnightUtc(p.year, p.month, p.day - p.monDayIdx + 7);
  const prevWeekStart = bkkMidnightUtc(p.year, p.month, p.day - p.monDayIdx - 7);

  // This Month (BKK)
  const monthStart = bkkMidnightUtc(p.year, p.month, 1);
  const nextMonthStart = bkkMidnightUtc(p.year, p.month + 1, 1);
  const prevMonthStart = bkkMidnightUtc(p.year, p.month - 1, 1);

  // This Year (BKK)
  const yearStart = bkkMidnightUtc(p.year, 0, 1);
  const nextYearStart = bkkMidnightUtc(p.year + 1, 0, 1);
  const prevYearStart = bkkMidnightUtc(p.year - 1, 0, 1);

  return {
    now,
    bkk: p,
    today: {
      start: todayStart,
      end: tomorrowStart,
      prevStart: yesterdayStart,
      prevEnd: todayStart,
      label: formatThaiShortDate(p.year, p.month, p.day),
    },
    thisWeek: {
      start: weekStart,
      end: nextWeekStart,
      prevStart: prevWeekStart,
      prevEnd: weekStart,
      label: `${formatThaiShortDate(weekStartDisplay.year, weekStartDisplay.month, weekStartDisplay.day)} – ${formatThaiShortDate(weekEndDisplay.year, weekEndDisplay.month, weekEndDisplay.day)}`,
    },
    thisMonth: {
      start: monthStart,
      end: nextMonthStart,
      prevStart: prevMonthStart,
      prevEnd: monthStart,
      label: `${TH_MONTHS[p.month]} ${p.year + 543}`,
    },
    thisYear: {
      start: yearStart,
      end: nextYearStart,
      prevStart: prevYearStart,
      prevEnd: yearStart,
      label: `ปี ${p.year + 543}`,
    },
  };
}

function resolveRangeWindow(query, now = new Date()) {
  const bkk = toBkkParts(now);
  const rawFrom = String(query.from || '').trim();
  const rawTo = String(query.to || '').trim();
  const range = String(query.range || '7d').trim();

  if (/^\d{4}-\d{2}-\d{2}$/.test(rawFrom) && /^\d{4}-\d{2}-\d{2}$/.test(rawTo)) {
    const [fy, fm, fd] = rawFrom.split('-').map(Number);
    const [ty, tm, td] = rawTo.split('-').map(Number);
    const start = bkkMidnightUtc(fy, fm - 1, fd);
    const end = bkkMidnightUtc(ty, tm - 1, td + 1);
    if (end > start) {
      const days = Math.ceil((end - start) / 86400000);
      return {
        range: 'custom',
        from: rawFrom,
        to: rawTo,
        start,
        end,
        granularity: days <= 2 ? 'hour' : days > 120 ? 'month' : 'day',
      };
    }
  }

  let days = 7;
  let granularity = 'day';
  if (range === '24h') {
    days = 1;
    granularity = 'hour';
  } else if (range === '14d') {
    days = 14;
  } else if (range === '30d') {
    days = 30;
  } else if (range === '90d') {
    days = 90;
  } else if (range === '365d') {
    days = 365;
    granularity = 'month';
  }

  const end = bkkMidnightUtc(bkk.year, bkk.month, bkk.day + 1);
  const start =
    range === '24h'
      ? bkkMidnightUtc(bkk.year, bkk.month, bkk.day)
      : bkkMidnightUtc(bkk.year, bkk.month, bkk.day - (days - 1));

  const sParts = toBkkParts(start);
  const eParts = toBkkParts(new Date(end.getTime() - 1));
  return {
    range: ['24h', '7d', '14d', '30d', '90d', '365d'].includes(range) ? range : '7d',
    from: formatBkkYmd(sParts.year, sParts.month, sParts.day),
    to: formatBkkYmd(eParts.year, eParts.month, eParts.day),
    start,
    end,
    granularity,
  };
}

// ============================================================================
// PUBLIC: First-Party PDPA Event Collector + Bot Shield
// ============================================================================
router.post('/collect', collectLimiter, async (req, res) => {
  if (!db.isDbConfigured()) {
    return res.status(202).json({ ok: true, recorded: false });
  }

  try {
    const body = req.body || {};
    const type = String(body.type || 'pageview').trim();
    const ua = String(req.headers['user-agent'] || '').slice(0, 300);
    const ip = String(req.ip || req.socket?.remoteAddress || 'unknown');
    const pagePath = normalizePagePath(body.page_path);

    // Ignore admin page tracking
    if (pagePath.startsWith('/admin')) {
      return res.status(202).json({ ok: true, recorded: false });
    }

    // Bot Shield Check
    const isWebdriver = body.webdriver === true;
    const isBotUa = !ua || BOT_UA_REGEX.test(ua);
    if (isWebdriver || isBotUa) {
      const reason = isWebdriver ? 'headless_webdriver' : !ua ? 'missing_user_agent' : 'known_bot_ua';
      db.query(
        'INSERT INTO analytics_bot_events (reason, user_agent, page_path, ip_hash) VALUES (?, ?, ?, ?)',
        [reason, ua || null, pagePath, sha256(ip)]
      ).catch(() => {});
      return res.status(202).json({ ok: true, filtered: 'bot' });
    }

    // Handle Client JS Error (RUM)
    if (type === 'js_error') {
      const message = String(body.message || 'Unknown error').trim().slice(0, 500);
      const source = String(body.source || '').trim().slice(0, 300) || null;
      const device = VALID_DEVICES.has(body.device_type)
        ? body.device_type
        : detectDevice(ua, body.viewport_width);
      await db.query(
        'INSERT INTO analytics_js_errors (page_path, message, source, device_type) VALUES (?, ?, ?, ?)',
        [pagePath, message, source, device]
      );
      invalidateOverviewCache();
      return res.status(202).json({ ok: true });
    }

    // Handle Lead / Course Action Event
    if (type === 'action') {
      const actionType = String(body.action_type || '').trim();
      if (!VALID_ACTIONS.has(actionType)) {
        return res.status(202).json({ ok: true, recorded: false });
      }
      const rawVisitor = String(body.visitor_id || `${ip}:${ua}`).trim();
      const visitorHash = sha256(rawVisitor);
      const sessionId = String(body.session_id || crypto.randomUUID()).trim().slice(0, 64);
      const actionLabel = String(body.action_label || '').trim().slice(0, 255) || null;
      await db.query(
        `INSERT INTO analytics_actions (visitor_hash, session_id, action_type, action_label, page_path)
         VALUES (?, ?, ?, ?, ?)`,
        [visitorHash, sessionId, actionType, actionLabel, pagePath]
      ).catch(() => {});
      invalidateOverviewCache();
      return res.status(202).json({ ok: true, recorded: true });
    }

    // Handle Engagement Update (dwell_seconds & scroll_depth via sendBeacon on unload)
    if (type === 'engage') {
      const eventId = String(body.event_id || '').trim().slice(0, 64);
      if (!eventId) return res.status(202).json({ ok: true });
      const dwell = Math.min(Math.max(Math.round(Number(body.dwell_seconds) || 0), 0), 7200);
      const scroll = Math.min(Math.max(Math.round(Number(body.scroll_depth) || 0), 0), 100);
      await db.query(
        `UPDATE analytics_events
         SET dwell_seconds = GREATEST(dwell_seconds, ?),
             scroll_depth = GREATEST(scroll_depth, ?)
         WHERE event_id = ?`,
        [dwell, scroll, eventId]
      );
      invalidateOverviewCache();
      return res.status(202).json({ ok: true });
    }

    // Handle Pageview
    const eventId = String(body.event_id || crypto.randomUUID()).trim().slice(0, 64);
    const rawVisitor = String(body.visitor_id || `${ip}:${ua}`).trim();
    const visitorHash = sha256(rawVisitor);
    const sessionId = String(body.session_id || crypto.randomUUID()).trim().slice(0, 64);
    const isReturning = body.is_returning ? 1 : 0;
    const pageTitle = String(body.page_title || '').trim().slice(0, 255) || null;
    const referrer = normalizeReferrer(body.referrer);
    const viewportWidth = Math.min(Math.max(Math.round(Number(body.viewport_width) || 0), 0), 10000) || null;
    const deviceType = VALID_DEVICES.has(body.device_type)
      ? body.device_type
      : detectDevice(ua, viewportWidth);
    const browser = detectBrowser(ua);
    const osName = detectOS(ua);
    const rawLoad = Math.round(Number(body.load_time_ms) || 0);
    const loadTimeMs = rawLoad > 0 && rawLoad <= 60000 ? rawLoad : null;
    const utmSource = String(body.utm_source || '').trim().slice(0, 100) || null;
    const utmMedium = String(body.utm_medium || '').trim().slice(0, 100) || null;
    const utmCampaign = String(body.utm_campaign || '').trim().slice(0, 150) || null;

    await db.query(
      `INSERT IGNORE INTO analytics_events
        (event_id, visitor_hash, session_id, is_returning, page_path, page_title, referrer, device_type, browser, os_name, viewport_width, load_time_ms, utm_source, utm_medium, utm_campaign)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        eventId,
        visitorHash,
        sessionId,
        isReturning,
        pagePath,
        pageTitle,
        referrer,
        deviceType,
        browser,
        osName,
        viewportWidth,
        loadTimeMs,
        utmSource,
        utmMedium,
        utmCampaign,
      ]
    );
    invalidateOverviewCache();
    return res.status(202).json({ ok: true, recorded: true });
  } catch (err) {
    // Analytics collector must never break user experience
    if (err.code !== 'ER_NO_SUCH_TABLE') {
      console.error('POST /api/analytics/collect error:', err.code || '', err.message);
    }
    return res.status(202).json({ ok: true, recorded: false });
  }
});

// ============================================================================
// Helper: Build Complete Analytics Overview Payload
// ============================================================================
async function computeOverview({ rangeQuery, deviceFilter, pageFilter = '' }) {
  const now = new Date();
  const bounds = getPeriodBounds(now);
  const windowInfo = resolveRangeWindow(rangeQuery, now);

  const cleanPageFilter = pageFilter ? normalizePagePath(pageFilter) : '';
  const deviceWhere = deviceFilter !== 'all' ? ' AND device_type = ?' : '';
  const deviceParam = deviceFilter !== 'all' ? [deviceFilter] : [];
  const pageWhere = cleanPageFilter ? ' AND page_path = ?' : '';
  const pageParam = cleanPageFilter ? [cleanPageFilter] : [];

  async function periodMetrics(start, end) {
    const sql = start
      ? `SELECT
           COUNT(DISTINCT visitor_hash) AS uv,
           COUNT(DISTINCT session_id) AS sessions,
           COUNT(*) AS pageviews
         FROM analytics_events
         WHERE created_at >= ? AND created_at < ?${deviceWhere}${pageWhere}`
      : `SELECT
           COUNT(DISTINCT visitor_hash) AS uv,
           COUNT(DISTINCT session_id) AS sessions,
           COUNT(*) AS pageviews
         FROM analytics_events
         WHERE 1=1${deviceWhere}${pageWhere}`;
    const params = start
      ? [toMysqlUtc(start), toMysqlUtc(end), ...deviceParam, ...pageParam]
      : [...deviceParam, ...pageParam];
    const rows = await db.query(sql, params);
    const r = rows[0] || {};
    return {
      uniqueVisitors: Number(r.uv) || 0,
      sessions: Number(r.sessions) || 0,
      pageViews: Number(r.pageviews) || 0,
    };
  }

  // Run all period KPIs + range events + actions + inquiries + bot/error counts in parallel!
  const [
    todayCur,
    todayPrev,
    weekCur,
    weekPrev,
    monthCur,
    monthPrev,
    yearCur,
    yearPrev,
    allTimeCur,
    rangeEvents,
    realtimeEvents,
    botTodayRows,
    jsErrTodayRows,
    rangeActions,
    rangeInquiriesRows,
  ] = await Promise.all([
    periodMetrics(bounds.today.start, bounds.today.end),
    periodMetrics(bounds.today.prevStart, bounds.today.prevEnd),
    periodMetrics(bounds.thisWeek.start, bounds.thisWeek.end),
    periodMetrics(bounds.thisWeek.prevStart, bounds.thisWeek.prevEnd),
    periodMetrics(bounds.thisMonth.start, bounds.thisMonth.end),
    periodMetrics(bounds.thisMonth.prevStart, bounds.thisMonth.prevEnd),
    periodMetrics(bounds.thisYear.start, bounds.thisYear.end),
    periodMetrics(bounds.thisYear.prevStart, bounds.thisYear.prevEnd),
    periodMetrics(null, null),
    db.query(
      `SELECT visitor_hash, session_id, is_returning, page_path, page_title, referrer,
              device_type, browser, os_name, load_time_ms, dwell_seconds, scroll_depth,
              utm_source, utm_medium, utm_campaign, created_at
       FROM analytics_events
       WHERE created_at >= ? AND created_at < ?${deviceWhere}${pageWhere}
       ORDER BY created_at DESC
       LIMIT 15000`,
      [toMysqlUtc(windowInfo.start), toMysqlUtc(windowInfo.end), ...deviceParam, ...pageParam]
    ),
    db.query(
      `SELECT event_id, visitor_hash, session_id, is_returning, page_path, page_title, referrer,
              device_type, browser, os_name, dwell_seconds, scroll_depth, load_time_ms, created_at
       FROM analytics_events
       WHERE 1=1${deviceWhere}${pageWhere}
       ORDER BY created_at DESC
       LIMIT 120`,
      [...deviceParam, ...pageParam]
    ),
    db.query('SELECT COUNT(*) AS total FROM analytics_bot_events WHERE created_at >= ?', [
      toMysqlUtc(bounds.today.start),
    ]),
    db.query('SELECT COUNT(*) AS total FROM analytics_js_errors WHERE created_at >= ?', [
      toMysqlUtc(bounds.today.start),
    ]),
    db.query(
      `SELECT visitor_hash, session_id, action_type, action_label, page_path, created_at
       FROM analytics_actions
       WHERE created_at >= ? AND created_at < ?
       ORDER BY created_at DESC
       LIMIT 5000`,
      [toMysqlUtc(windowInfo.start), toMysqlUtc(windowInfo.end)]
    ).catch(() => []),
    db.query(
      `SELECT COUNT(*) AS total
       FROM inquiries
       WHERE created_at >= ? AND created_at < ? AND deleted_at IS NULL`,
      [toMysqlUtc(windowInfo.start), toMysqlUtc(windowInfo.end)]
    ).catch(() => [{ total: 0 }]),
  ]);

  // --- Aggregate Engagement, Time Series, Top/Landing/Exit Pages, Heatmap, Devices, OS, UTM, Funnel ---
  const sessionPageCount = new Map();
  const sessionReturning = new Map();
  const sessionEventsMap = new Map();
  const pageMap = new Map();
  const deviceMap = { desktop: 0, mobile: 0, tablet: 0 };
  const browserMap = new Map();
  const osMap = new Map();
  const referrerSessionMap = new Map();
  const utmMap = new Map();

  // Funnel visitor sets
  const allVisitorsSet = new Set();
  const exploredVisitorsSet = new Set();
  const highIntentVisitorsSet = new Set();
  const contactSubmittedVisitorsSet = new Set();

  // 7 days (Mon=0..Sun=6) x 24 hours heatmap
  const heatmap = Array.from({ length: 7 }, () => Array(24).fill(0));

  // Pre-build time-series buckets so charts have continuous zero-filled X-axis!
  const seriesBuckets = new Map();
  if (windowInfo.granularity === 'hour') {
    for (let h = 0; h < 24; h++) {
      const key = String(h).padStart(2, '0');
      seriesBuckets.set(key, { key, label: `${key}:00`, uv: new Set(), sessions: new Set(), pageViews: 0 });
    }
  } else if (windowInfo.granularity === 'month') {
    for (let i = 11; i >= 0; i--) {
      const d = bkkMidnightUtc(bounds.bkk.year, bounds.bkk.month - i, 1);
      const bp = toBkkParts(d);
      const key = `${bp.year}-${String(bp.month + 1).padStart(2, '0')}`;
      seriesBuckets.set(key, {
        key,
        label: `${TH_MONTHS[bp.month]} ${String(bp.year + 543).slice(-2)}`,
        uv: new Set(),
        sessions: new Set(),
        pageViews: 0,
      });
    }
  } else {
    const totalDays = Math.min(120, Math.max(1, Math.round((windowInfo.end - windowInfo.start) / 86400000)));
    const startP = toBkkParts(windowInfo.start);
    const useWeekdayPrefix = totalDays <= 14;
    for (let i = 0; i < totalDays; i++) {
      const d = bkkMidnightUtc(startP.year, startP.month, startP.day + i);
      const bp = toBkkParts(d);
      const key = formatBkkYmd(bp.year, bp.month, bp.day);
      seriesBuckets.set(key, {
        key,
        label: useWeekdayPrefix
          ? `${TH_DAYS_MON_FIRST[bp.monDayIdx]} ${bp.day}`
          : formatThaiShortDate(bp.year, bp.month, bp.day),
        uv: new Set(),
        sessions: new Set(),
        pageViews: 0,
      });
    }
  }

  let dwellSum = 0;
  let scrollSum = 0;
  let loadSum = 0;
  let loadCount = 0;

  for (const ev of rangeEvents) {
    const dt = new Date(ev.created_at);
    const bp = toBkkParts(dt);

    // Heatmap cell
    heatmap[bp.monDayIdx][bp.hour] += 1;

    // Time series bucket
    const bucketKey =
      windowInfo.granularity === 'hour'
        ? String(bp.hour).padStart(2, '0')
        : windowInfo.granularity === 'month'
        ? `${bp.year}-${String(bp.month + 1).padStart(2, '0')}`
        : formatBkkYmd(bp.year, bp.month, bp.day);

    let bucket = seriesBuckets.get(bucketKey);
    if (!bucket) {
      bucket = { key: bucketKey, label: bucketKey, uv: new Set(), sessions: new Set(), pageViews: 0 };
      seriesBuckets.set(bucketKey, bucket);
    }
    bucket.uv.add(ev.visitor_hash);
    bucket.sessions.add(ev.session_id);
    bucket.pageViews += 1;

    // Session metrics & journey grouping
    sessionPageCount.set(ev.session_id, (sessionPageCount.get(ev.session_id) || 0) + 1);
    if (!sessionReturning.has(ev.session_id)) {
      sessionReturning.set(ev.session_id, Boolean(ev.is_returning));
    }
    let sEvs = sessionEventsMap.get(ev.session_id);
    if (!sEvs) {
      sEvs = [];
      sessionEventsMap.set(ev.session_id, sEvs);
    }
    sEvs.push(ev);

    // Funnel tracking from page visits
    const pKey = ev.page_path || '/';
    allVisitorsSet.add(ev.visitor_hash);
    if (/^\/(consultancy|compliance|training|clients)/i.test(pKey)) {
      exploredVisitorsSet.add(ev.visitor_hash);
    }
    if (/^\/(training|contact)/i.test(pKey)) {
      exploredVisitorsSet.add(ev.visitor_hash);
      highIntentVisitorsSet.add(ev.visitor_hash);
    }

    // Engagement sums
    dwellSum += Number(ev.dwell_seconds) || 0;
    scrollSum += Number(ev.scroll_depth) || 0;
    if (ev.load_time_ms && Number(ev.load_time_ms) > 0) {
      loadSum += Number(ev.load_time_ms);
      loadCount += 1;
    }

    // Top pages
    let pEntry = pageMap.get(pKey);
    if (!pEntry) {
      pEntry = {
        page_path: pKey,
        page_title: ev.page_title || pKey,
        pageViews: 0,
        uv: new Set(),
        dwellSum: 0,
        scrollSum: 0,
      };
      pageMap.set(pKey, pEntry);
    }
    pEntry.pageViews += 1;
    pEntry.uv.add(ev.visitor_hash);
    pEntry.dwellSum += Number(ev.dwell_seconds) || 0;
    pEntry.scrollSum += Number(ev.scroll_depth) || 0;
    if (ev.page_title && pEntry.page_title === pKey) pEntry.page_title = ev.page_title;

    // Device / Browser / OS / Referrer / UTM
    if (Object.prototype.hasOwnProperty.call(deviceMap, ev.device_type)) {
      deviceMap[ev.device_type] += 1;
    }
    const br = ev.browser || 'Other';
    browserMap.set(br, (browserMap.get(br) || 0) + 1);
    const os = ev.os_name || 'Other';
    osMap.set(os, (osMap.get(os) || 0) + 1);

    const rf = ev.referrer || 'Direct';
    if (!referrerSessionMap.has(rf)) referrerSessionMap.set(rf, new Set());
    referrerSessionMap.get(rf).add(ev.session_id);

    if (ev.utm_source || ev.utm_medium || ev.utm_campaign) {
      const utmKey = [ev.utm_source || '(direct)', ev.utm_medium || '-', ev.utm_campaign || '-'].join(' / ');
      if (!utmMap.has(utmKey)) {
        utmMap.set(utmKey, {
          label: utmKey,
          source: ev.utm_source || '(direct)',
          medium: ev.utm_medium || '-',
          campaign: ev.utm_campaign || '-',
          sessions: new Set(),
          pageViews: 0,
        });
      }
      const u = utmMap.get(utmKey);
      u.sessions.add(ev.session_id);
      u.pageViews += 1;
    }
  }

  // Landing & Exit pages computed from chronological order per session
  const landingMap = new Map();
  const exitMap = new Map();
  for (const [, evs] of sessionEventsMap.entries()) {
    // rangeEvents is DESC, so last item is earliest (landing), first item is latest (exit)
    const landingEv = evs[evs.length - 1];
    const exitEv = evs[0];
    if (landingEv) {
      const k = landingEv.page_path || '/';
      if (!landingMap.has(k)) landingMap.set(k, { page_path: k, page_title: landingEv.page_title || k, sessions: 0, uv: new Set(), dwellSum: 0, scrollSum: 0 });
      const e = landingMap.get(k);
      e.sessions += 1;
      e.uv.add(landingEv.visitor_hash);
      e.dwellSum += Number(landingEv.dwell_seconds) || 0;
      e.scrollSum += Number(landingEv.scroll_depth) || 0;
    }
    if (exitEv) {
      const k = exitEv.page_path || '/';
      if (!exitMap.has(k)) exitMap.set(k, { page_path: k, page_title: exitEv.page_title || k, sessions: 0, uv: new Set(), dwellSum: 0, scrollSum: 0 });
      const e = exitMap.get(k);
      e.sessions += 1;
      e.uv.add(exitEv.visitor_hash);
      e.dwellSum += Number(exitEv.dwell_seconds) || 0;
      e.scrollSum += Number(exitEv.scroll_depth) || 0;
    }
  }

  // Lead Actions & Course Interest
  let courseViews = 0;
  let contactSubmitsAction = 0;
  let phoneCopies = 0;
  let emailSocial = 0;
  const courseCountMap = new Map();

  for (const act of rangeActions) {
    if (act.action_type === 'course_view') {
      courseViews += 1;
      highIntentVisitorsSet.add(act.visitor_hash);
      exploredVisitorsSet.add(act.visitor_hash);
      if (act.action_label) {
        courseCountMap.set(act.action_label, (courseCountMap.get(act.action_label) || 0) + 1);
      }
    } else if (act.action_type === 'contact_submit') {
      contactSubmitsAction += 1;
      contactSubmittedVisitorsSet.add(act.visitor_hash);
      highIntentVisitorsSet.add(act.visitor_hash);
      exploredVisitorsSet.add(act.visitor_hash);
    } else if (act.action_type === 'phone_click' || act.action_type === 'copy_action') {
      phoneCopies += 1;
      highIntentVisitorsSet.add(act.visitor_hash);
    } else if (act.action_type === 'email_click' || act.action_type === 'social_click') {
      emailSocial += 1;
      highIntentVisitorsSet.add(act.visitor_hash);
    }
  }

  const dbInquiriesInRange = Number(rangeInquiriesRows?.[0]?.total) || 0;
  const contactSubmitsTotal = Math.max(contactSubmitsAction, dbInquiriesInRange);
  const totalVisitorsCount = allVisitorsSet.size;
  const funnelConverted = Math.min(
    Math.max(contactSubmittedVisitorsSet.size, dbInquiriesInRange),
    Math.max(totalVisitorsCount, dbInquiriesInRange)
  );
  const funnelTotal = Math.max(totalVisitorsCount, funnelConverted);
  const funnelHighIntent = Math.max(highIntentVisitorsSet.size, funnelConverted);
  const funnelExplored = Math.max(exploredVisitorsSet.size, funnelHighIntent);
  const conversionRate = funnelTotal > 0 ? Math.round((funnelConverted / funnelTotal) * 1000) / 10 : 0;

  const totalEvents = rangeEvents.length;
  const totalSessions = sessionPageCount.size;
  let bouncedSessions = 0;
  for (const cnt of sessionPageCount.values()) {
    if (cnt <= 1) bouncedSessions += 1;
  }

  let returningSessions = 0;
  for (const isRet of sessionReturning.values()) {
    if (isRet) returningSessions += 1;
  }

  const returningPercent = totalSessions > 0 ? Math.round((returningSessions / totalSessions) * 100) : 0;
  const newPercent = totalSessions > 0 ? 100 - returningPercent : 0;

  // Find Peak Hour from heatmap
  let peakDayIdx = 0;
  let peakHour = 11;
  let peakCount = 0;
  for (let d = 0; d < 7; d++) {
    for (let h = 0; h < 24; h++) {
      if (heatmap[d][h] > peakCount) {
        peakCount = heatmap[d][h];
        peakDayIdx = d;
        peakHour = h;
      }
    }
  }
  const peakNextHour = (peakHour + 1) % 24;
  const peakLabel =
    peakCount > 0
      ? `วัน${TH_DAYS_MON_FIRST[peakDayIdx]} เวลา ${String(peakHour).padStart(2, '0')}:00–${String(peakNextHour).padStart(2, '0')}:00 น.`
      : 'ยังไม่มีข้อมูลช่วงเวลาทองในช่วงนี้';

  // Active visitors & pages in last 5 minutes + grouped anonymous recent visits
  const fiveMinAgo = Date.now() - 5 * 60 * 1000;
  const activeVisitors5m = new Set();
  const activePagesMap = new Map();
  const recentSessionMap = new Map();

  const realtimeFeed = realtimeEvents.slice(0, 25).map((ev) => ({
    event_id: ev.event_id,
    page_path: ev.page_path,
    page_title: ev.page_title || ev.page_path,
    device_type: ev.device_type,
    browser: ev.browser || 'Other',
    os_name: ev.os_name || '',
    referrer: ev.referrer || 'Direct',
    is_returning: Boolean(ev.is_returning),
    dwell_seconds: Number(ev.dwell_seconds) || 0,
    scroll_depth: Number(ev.scroll_depth) || 0,
    load_time_ms: ev.load_time_ms ? Number(ev.load_time_ms) : null,
    created_at: ev.created_at,
  }));

  for (const ev of realtimeEvents) {
    const ts = new Date(ev.created_at).getTime();
    const isOnline = ts >= fiveMinAgo;
    if (isOnline) {
      if (!activeVisitors5m.has(ev.visitor_hash)) {
        activeVisitors5m.add(ev.visitor_hash);
        activePagesMap.set(ev.page_path || '/', (activePagesMap.get(ev.page_path || '/') || 0) + 1);
      }
    }

    let sess = recentSessionMap.get(ev.session_id);
    if (!sess) {
      sess = {
        session_id: ev.session_id,
        isOnline,
        isReturning: Boolean(ev.is_returning),
        deviceType: ev.device_type || 'desktop',
        browser: ev.browser || 'Other',
        osName: ev.os_name || '',
        referrer: ev.referrer || 'Direct',
        lastActivityAt: ev.created_at,
        totalDwellSeconds: 0,
        steps: [],
      };
      recentSessionMap.set(ev.session_id, sess);
    }
    if (isOnline) sess.isOnline = true;
    sess.totalDwellSeconds += Number(ev.dwell_seconds) || 0;
    sess.steps.push({
      page_path: ev.page_path || '/',
      page_title: ev.page_title || ev.page_path || '/',
      dwell_seconds: Number(ev.dwell_seconds) || 0,
      scroll_depth: Number(ev.scroll_depth) || 0,
      created_at: ev.created_at,
    });
  }

  const recentVisits = Array.from(recentSessionMap.values())
    .slice(0, 20)
    .map((s) => {
      const chronoSteps = s.steps.slice().reverse();
      // Deduplicate consecutive identical pages in path summary
      const pathSummary = [];
      for (const st of chronoSteps) {
        if (pathSummary[pathSummary.length - 1] !== st.page_path) {
          pathSummary.push(st.page_path);
        }
      }
      return {
        session_id: s.session_id,
        isOnline: s.isOnline,
        isReturning: s.isReturning,
        deviceType: s.deviceType,
        browser: s.browser,
        osName: s.osName,
        referrer: s.referrer,
        lastActivityAt: s.lastActivityAt,
        pageCount: chronoSteps.length,
        totalDwellSeconds: s.totalDwellSeconds,
        pathSummary,
        steps: chronoSteps,
      };
    });

  const activePages5m = Array.from(activePagesMap.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([page_path, count]) => ({ page_path, count }));

  const topPages = Array.from(pageMap.values())
    .sort((a, b) => b.pageViews - a.pageViews)
    .slice(0, 12)
    .map((p) => ({
      page_path: p.page_path,
      page_title: p.page_title,
      pageViews: p.pageViews,
      uniqueVisitors: p.uv.size,
      avgDwellSeconds: p.pageViews ? Math.round(p.dwellSum / p.pageViews) : 0,
      avgScrollDepth: p.pageViews ? Math.round(p.scrollSum / p.pageViews) : 0,
      sharePercent: totalEvents ? Math.round((p.pageViews / totalEvents) * 1000) / 10 : 0,
    }));

  const formatSessionPages = (m) =>
    Array.from(m.values())
      .sort((a, b) => b.sessions - a.sessions)
      .slice(0, 10)
      .map((p) => ({
        page_path: p.page_path,
        page_title: p.page_title,
        pageViews: p.sessions,
        sessions: p.sessions,
        uniqueVisitors: p.uv.size,
        avgDwellSeconds: p.sessions ? Math.round(p.dwellSum / p.sessions) : 0,
        avgScrollDepth: p.sessions ? Math.round(p.scrollSum / p.sessions) : 0,
        sharePercent: totalSessions ? Math.round((p.sessions / totalSessions) * 1000) / 10 : 0,
      }));

  const visitorsOverTime = Array.from(seriesBuckets.values()).map((b) => ({
    key: b.key,
    label: b.label,
    uniqueVisitors: b.uv.size,
    sessions: b.sessions.size,
    pageViews: b.pageViews,
  }));

  const topBrowsers = Array.from(browserMap.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([name, count]) => ({ name, count, percent: totalEvents ? Math.round((count / totalEvents) * 100) : 0 }));

  const osBreakdown = Array.from(osMap.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([name, count]) => ({ name, count, percent: totalEvents ? Math.round((count / totalEvents) * 100) : 0 }));

  const topReferrers = Array.from(referrerSessionMap.entries())
    .map(([name, sessSet]) => ({ name, count: sessSet.size }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8)
    .map((r) => ({
      name: r.name,
      count: r.count,
      percent: totalSessions ? Math.round((r.count / totalSessions) * 100) : 0,
    }));

  const utmCampaigns = Array.from(utmMap.values())
    .sort((a, b) => b.sessions.size - a.sessions.size)
    .slice(0, 10)
    .map((u) => ({
      label: u.label,
      source: u.source,
      medium: u.medium,
      campaign: u.campaign,
      sessions: u.sessions.size,
      pageViews: u.pageViews,
    }));

  const topCourses = Array.from(courseCountMap.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([name, count]) => ({ name, count }));

  return {
    generatedAt: now.toISOString(),
    timezone: 'Asia/Bangkok (UTC+7)',
    filter: {
      range: windowInfo.range,
      from: windowInfo.from,
      to: windowInfo.to,
      device: deviceFilter,
      page: cleanPageFilter || null,
      granularity: windowInfo.granularity,
    },
    periods: {
      today: {
        ...todayCur,
        label: bounds.today.label,
        deltaPercent: calcDelta(todayCur.uniqueVisitors, todayPrev.uniqueVisitors),
      },
      thisWeek: {
        ...weekCur,
        label: bounds.thisWeek.label,
        deltaPercent: calcDelta(weekCur.uniqueVisitors, weekPrev.uniqueVisitors),
      },
      thisMonth: {
        ...monthCur,
        label: bounds.thisMonth.label,
        deltaPercent: calcDelta(monthCur.uniqueVisitors, monthPrev.uniqueVisitors),
      },
      thisYear: {
        ...yearCur,
        label: bounds.thisYear.label,
        deltaPercent: calcDelta(yearCur.uniqueVisitors, yearPrev.uniqueVisitors),
      },
      allTime: {
        ...allTimeCur,
        label: 'สะสมทั้งหมด',
      },
    },
    engagement: {
      avgDwellSeconds: totalEvents ? Math.round(dwellSum / totalEvents) : 0,
      avgScrollDepth: totalEvents ? Math.round(scrollSum / totalEvents) : 0,
      bounceRate: totalSessions ? Math.round((bouncedSessions / totalSessions) * 1000) / 10 : 0,
      pagesPerSession: totalSessions ? Math.round((totalEvents / totalSessions) * 10) / 10 : 0,
      newPercent,
      returningPercent,
      avgLoadTimeSec: loadCount ? Math.round((loadSum / loadCount / 1000) * 100) / 100 : 0,
      botsBlockedToday: Number(botTodayRows[0]?.total) || 0,
      jsErrorsToday: Number(jsErrTodayRows[0]?.total) || 0,
    },
    peakHour: {
      dayIndex: peakDayIdx,
      dayNameTh: TH_DAYS_MON_FIRST[peakDayIdx],
      hour: peakHour,
      count: peakCount,
      label: peakLabel,
    },
    funnel: {
      totalVisitors: funnelTotal,
      exploredServices: funnelExplored,
      highIntent: funnelHighIntent,
      contactSubmitted: funnelConverted,
      conversionRate,
    },
    visitorsOverTime,
    topPages,
    pagesIntelligence: {
      top: topPages,
      landing: formatSessionPages(landingMap),
      exit: formatSessionPages(exitMap),
    },
    heatmap: {
      days: TH_DAYS_MON_FIRST,
      matrix: heatmap,
      maxCount: peakCount,
    },
    devices: deviceMap,
    browsers: topBrowsers,
    osBreakdown,
    referrers: topReferrers,
    utmCampaigns,
    leadActions: {
      courseViews,
      contactSubmits: contactSubmitsTotal,
      phoneCopies,
      emailSocial,
      topCourses,
    },
    realtime: {
      activeNow5m: activeVisitors5m.size,
      activePages5m,
      events: realtimeFeed,
    },
    recentVisits,
  };
}

// ============================================================================
// ADMIN: Analytics Overview Endpoint
// ============================================================================
router.get('/overview', requireAdmin, async (req, res) => {
  if (!db.isDbConfigured()) {
    return res.status(503).json({
      ok: false,
      code: 'DB_NOT_CONFIGURED',
      error: 'ระบบฐานข้อมูล TiDB ยังไม่ได้ตั้งค่าใน backend/.env',
    });
  }

  try {
    const rawDevice = String(req.query.device || 'all').trim().toLowerCase();
    const deviceFilter = VALID_DEVICES.has(rawDevice) ? rawDevice : 'all';
    const pageFilter = String(req.query.page || '').trim();
    const cacheKey = `${req.query.range || '7d'}|${req.query.from || ''}|${req.query.to || ''}|${deviceFilter}|${pageFilter}`;
    const bypassCache = req.query.fresh === '1';

    const cached = overviewCache.get(cacheKey);
    if (!bypassCache && cached && Date.now() < cached.expiresAt) {
      return res.json({ ok: true, cached: true, data: cached.data });
    }

    const data = await computeOverview({ rangeQuery: req.query, deviceFilter, pageFilter });
    if (overviewCache.size > 40) overviewCache.clear();
    overviewCache.set(cacheKey, { data, expiresAt: Date.now() + OVERVIEW_CACHE_TTL_MS });

    return res.json({ ok: true, cached: false, data });
  } catch (err) {
    if (err.code === 'ER_NO_SUCH_TABLE') {
      return res.status(503).json({
        ok: false,
        code: 'ANALYTICS_SCHEMA_MISSING',
        error: 'ยังไม่ได้สร้างตาราง analytics_events บน TiDB กรุณารันคำสั่ง npm run db:init ในโฟลเดอร์ backend',
      });
    }
    console.error(`[${req.requestId || '-'}] GET /api/analytics/overview error:`, err.code || '', err.message);
    return res.status(err.status || 500).json({ ok: false, error: err.message });
  }
});

// ============================================================================
// ADMIN: Export CSV (UTF-8 BOM for Thai Excel) or JSON
// ============================================================================
router.get('/export', requireAdmin, async (req, res) => {
  if (!db.isDbConfigured()) {
    return res.status(503).json({ ok: false, error: 'TiDB not configured' });
  }

  try {
    const format = String(req.query.format || 'csv').toLowerCase();
    const rawDevice = String(req.query.device || 'all').trim().toLowerCase();
    const deviceFilter = VALID_DEVICES.has(rawDevice) ? rawDevice : 'all';
    const data = await computeOverview({ rangeQuery: req.query, deviceFilter });

    const filenameBase = `hsc-aviation-analytics-${data.filter.from}-to-${data.filter.to}`;

    if (format === 'json') {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filenameBase}.json"`);
      return res.send(JSON.stringify(data, null, 2));
    }

    const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [
      'Section,Label,Unique Visitors,Sessions,Page Views,Avg Dwell (s),Avg Scroll (%)',
      `Period,วันนี้ (${data.periods.today.label}),${data.periods.today.uniqueVisitors},${data.periods.today.sessions},${data.periods.today.pageViews},,`,
      `Period,สัปดาห์นี้ (${data.periods.thisWeek.label}),${data.periods.thisWeek.uniqueVisitors},${data.periods.thisWeek.sessions},${data.periods.thisWeek.pageViews},,`,
      `Period,เดือนนี้ (${data.periods.thisMonth.label}),${data.periods.thisMonth.uniqueVisitors},${data.periods.thisMonth.sessions},${data.periods.thisMonth.pageViews},,`,
      `Period,ปีนี้ (${data.periods.thisYear.label}),${data.periods.thisYear.uniqueVisitors},${data.periods.thisYear.sessions},${data.periods.thisYear.pageViews},,`,
      `Period,ทั้งหมด (All Time),${data.periods.allTime.uniqueVisitors},${data.periods.allTime.sessions},${data.periods.allTime.pageViews},,`,
      '',
      'Time Series,Date/Hour,Unique Visitors,Sessions,Page Views,,',
      ...data.visitorsOverTime.map(
        (row) => `Series,${csvCell(row.label)},${row.uniqueVisitors},${row.sessions},${row.pageViews},,`
      ),
      '',
      'Top Pages,Page Path,Unique Visitors,,Page Views,Avg Dwell (s),Avg Scroll (%)',
      ...data.topPages.map(
        (p) => `Page,${csvCell(`${p.page_path} (${p.page_title})`)},${p.uniqueVisitors},,${p.pageViews},${p.avgDwellSeconds},${p.avgScrollDepth}`
      ),
    ];

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filenameBase}.csv"`);
    return res.send('\uFEFF' + lines.join('\r\n'));
  } catch (err) {
    console.error('GET /api/analytics/export error:', err.message);
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ============================================================================
// ADMIN: Security & Audit Dashboard Data
// ============================================================================
router.get('/security', requireAdmin, async (req, res) => {
  try {
    const dbStatus = await db.testConnection({ force: true });
    let botLogs = [];
    let jsErrors = [];
    let emailLogs = [];
    let auditLogs = [];

    if (dbStatus.connected) {
      const [bots, errs, emails, audits] = await Promise.all([
        db.query('SELECT id, reason, user_agent, page_path, created_at FROM analytics_bot_events ORDER BY created_at DESC LIMIT 30').catch(() => []),
        db.query('SELECT id, page_path, message, source, device_type, created_at FROM analytics_js_errors ORDER BY created_at DESC LIMIT 30').catch(() => []),
        db.query('SELECT id, inquiry_id, email_type, recipient_email, subject, resend_email_id, status, error_message, created_at FROM email_logs ORDER BY created_at DESC LIMIT 40').catch(() => []),
        auditLog.getRecentAuditLogs(50),
      ]);
      botLogs = bots;
      jsErrors = errs;
      emailLogs = emails;
      auditLogs = audits;
    }

    return res.json({
      ok: true,
      data: {
        system: {
          uptimeSeconds: Math.floor(process.uptime()),
          database: dbStatus,
          emailProvider: mailer.getEmailProvider(),
          resendConfigured: mailer.isEmailConfigured(),
          emailQueue: emailQueue.getStats(),
          usingDefaultAdminKey: isDefaultAdminKey(),
          inactivityTimeoutMinutes: 30,
        },
        auditLogs,
        botLogs,
        jsErrors,
        emailLogs,
      },
    });
  } catch (err) {
    console.error('GET /api/analytics/security error:', err.message);
    return res.status(500).json({ ok: false, error: err.message });
  }
});

module.exports = router;
