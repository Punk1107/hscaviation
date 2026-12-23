/**
 * TiDB / MySQL High-Availability Production Connection Layer
 * - TiDB Cloud Serverless TLS 1.2+ support & 64-bit BIGINT safety
 * - Per-query timeout protection (10s) to prevent hung worker sockets
 * - Lightweight Circuit Breaker (CLOSED -> OPEN -> HALF_OPEN) for fail-fast resilience
 * - Automatic retry with jitter on transient TiDB Serverless idle-wakeup errors
 * - Cached health check (5s TTL) + atomic transaction() + graceful closePool()
 */

const mysql = require('mysql2/promise');

let pool = null;

const QUERY_TIMEOUT_MS = Number(process.env.DB_QUERY_TIMEOUT_MS || 10000);
const CIRCUIT_FAILURE_THRESHOLD = 5;
const CIRCUIT_COOLDOWN_MS = 15000;
const HEALTH_CACHE_TTL_MS = 5000;

const TRANSIENT_DB_ERRORS = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'PROTOCOL_CONNECTION_LOST',
  'PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR',
  'ER_SERVER_SHUTDOWN',
  'PROTOCOL_SEQUENCE_TIMEOUT',
]);

const CONNECTIVITY_ERRORS = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'ETIMEDOUT',
  'ECONNRESET',
  'EHOSTUNREACH',
  'PROTOCOL_CONNECTION_LOST',
]);

// Circuit Breaker State
const circuit = {
  state: 'CLOSED', // CLOSED | OPEN | HALF_OPEN
  consecutiveFailures: 0,
  openedAt: 0,
  lastError: null,
};

// Cached Health Check State
let healthCache = {
  value: null,
  expiresAt: 0,
};

function getCircuitStatus() {
  if (circuit.state === 'OPEN' && Date.now() - circuit.openedAt >= CIRCUIT_COOLDOWN_MS) {
    circuit.state = 'HALF_OPEN';
  }
  return {
    state: circuit.state,
    consecutiveFailures: circuit.consecutiveFailures,
    cooldownRemainingMs:
      circuit.state === 'OPEN'
        ? Math.max(0, CIRCUIT_COOLDOWN_MS - (Date.now() - circuit.openedAt))
        : 0,
  };
}

function recordSuccess() {
  circuit.state = 'CLOSED';
  circuit.consecutiveFailures = 0;
  circuit.openedAt = 0;
  circuit.lastError = null;
}

function recordFailure(err) {
  if (!err || (!CONNECTIVITY_ERRORS.has(err.code) && err.fatal !== true)) {
    return;
  }
  circuit.consecutiveFailures += 1;
  circuit.lastError = err.message;
  if (circuit.consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
    circuit.state = 'OPEN';
    circuit.openedAt = Date.now();
  }
}

function assertCircuitAllows() {
  const status = getCircuitStatus();
  if (status.state === 'OPEN') {
    const err = new Error(
      `ฐานข้อมูล TiDB ชั่วคราวไม่ตอบสนอง ระบบพักการเชื่อมต่ออัตโนมัติ (ลองใหม่อีกครั้งใน ${Math.ceil(status.cooldownRemainingMs / 1000)} วินาที)`
    );
    err.code = 'DB_CIRCUIT_OPEN';
    err.status = 503;
    throw err;
  }
}

function resetCircuit() {
  recordSuccess();
  healthCache = { value: null, expiresAt: 0 };
}

function isDbConfigured() {
  const host = (process.env.TIDB_HOST || '').trim();
  const user = (process.env.TIDB_USER || '').trim();
  const pass = process.env.TIDB_PASSWORD || '';
  return Boolean(
    host &&
      user &&
      user !== 'your_tidb_username' &&
      pass !== 'your_tidb_password'
  );
}

function getPool() {
  if (pool) return pool;

  const useSSL = String(process.env.TIDB_SSL || 'true').toLowerCase() !== 'false';

  pool = mysql.createPool({
    host: (process.env.TIDB_HOST || '127.0.0.1').trim(),
    port: Number(process.env.TIDB_PORT || 4000),
    user: (process.env.TIDB_USER || 'root').trim(),
    password: process.env.TIDB_PASSWORD || '',
    database: (process.env.TIDB_DATABASE || 'hsc_aviation').trim(),
    charset: 'utf8mb4',
    timezone: 'Z',
    supportBigNumbers: true,
    bigNumberStrings: true,
    connectTimeout: 12000,
    waitForConnections: true,
    connectionLimit: Number(process.env.DB_POOL_LIMIT || 12),
    maxIdle: 6,
    idleTimeout: 60000,
    queueLimit: 100,
    enableKeepAlive: true,
    keepAliveInitialDelay: 10000,
    ssl: useSSL
      ? {
          minVersion: 'TLSv1.2',
          rejectUnauthorized: true,
        }
      : undefined,
  });

  return pool;
}

async function withRetry(fn, maxRetries = 1) {
  assertCircuitAllows();
  let lastError;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const result = await fn();
      recordSuccess();
      return result;
    } catch (err) {
      lastError = err;
      const isTransient = TRANSIENT_DB_ERRORS.has(err.code) || err.fatal === true;
      if (!isTransient || attempt === maxRetries) {
        recordFailure(err);
        throw err;
      }
      const jitter = Math.floor(Math.random() * 120);
      await new Promise((r) => setTimeout(r, 200 * (attempt + 1) + jitter));
    }
  }
  throw lastError;
}

async function query(sql, params = []) {
  return withRetry(async () => {
    const db = getPool();
    const [rows] = await db.execute({ sql, values: params, timeout: QUERY_TIMEOUT_MS });
    return rows;
  });
}

async function transaction(callback) {
  assertCircuitAllows();
  const db = getPool();
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const result = await callback(conn);
    await conn.commit();
    recordSuccess();
    return result;
  } catch (err) {
    recordFailure(err);
    try {
      await conn.rollback();
    } catch (rbErr) {
      console.error('Transaction rollback error:', rbErr.message);
    }
    throw err;
  } finally {
    conn.release();
  }
}

async function testConnection({ force = false } = {}) {
  const now = Date.now();
  if (!force && healthCache.value && now < healthCache.expiresAt) {
    return { ...healthCache.value, cached: true };
  }

  if (!isDbConfigured()) {
    const res = {
      configured: false,
      connected: false,
      circuit: getCircuitStatus(),
      message: 'TiDB credentials not configured yet in backend/.env',
    };
    healthCache = { value: res, expiresAt: now + HEALTH_CACHE_TTL_MS };
    return res;
  }

  const startedAt = Date.now();
  try {
    const rows = await withRetry(async () => {
      const db = getPool();
      const [r] = await db.query({ sql: 'SELECT 1 AS ok, VERSION() AS version', timeout: 6000 });
      return r;
    });
    const res = {
      configured: true,
      connected: true,
      latencyMs: Date.now() - startedAt,
      version: rows[0]?.version || 'TiDB/MySQL',
      circuit: getCircuitStatus(),
    };
    healthCache = { value: res, expiresAt: now + HEALTH_CACHE_TTL_MS };
    return res;
  } catch (err) {
    let hint = err.message;
    if (err.code === 'ER_BAD_DB_ERROR') {
      hint = `Database "${process.env.TIDB_DATABASE || 'hsc_aviation'}" ยังไม่ถูกสร้าง กรุณารัน npm run db:init`;
    }
    const res = {
      configured: true,
      connected: false,
      latencyMs: Date.now() - startedAt,
      code: err.code || null,
      circuit: getCircuitStatus(),
      message: hint,
    };
    healthCache = { value: res, expiresAt: now + HEALTH_CACHE_TTL_MS };
    return res;
  }
}

async function closePool() {
  if (pool) {
    const p = pool;
    pool = null;
    await p.end();
  }
}

module.exports = {
  getPool,
  query,
  transaction,
  isDbConfigured,
  testConnection,
  getCircuitStatus,
  resetCircuit,
  closePool,
};
