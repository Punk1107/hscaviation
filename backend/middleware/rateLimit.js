/**
 * Memory-Bounded Sliding-Window Rate Limiter
 * - Caps tracked IPs (LRU eviction at MAX_TRACKED_IPS) so memory stays strictly O(1)
 * - Emits standard X-RateLimit-Limit, X-RateLimit-Remaining, and Retry-After headers
 */

const MAX_TRACKED_IPS = 10000;

function createRateLimiter({ windowMs = 15 * 60 * 1000, maxRequests = 10 } = {}) {
  const hits = new Map();

  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [key, timestamps] of hits.entries()) {
      const fresh = timestamps.filter((t) => now - t < windowMs);
      if (fresh.length === 0) hits.delete(key);
      else hits.set(key, fresh);
    }
  }, 10 * 60 * 1000);
  if (cleanup.unref) cleanup.unref();

  return (req, res, next) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const now = Date.now();
    const recent = (hits.get(ip) || []).filter((t) => now - t < windowMs);

    res.setHeader('X-RateLimit-Limit', String(maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, maxRequests - recent.length)));

    if (recent.length >= maxRequests) {
      const oldest = recent[0];
      const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({
        ok: false,
        code: 'RATE_LIMITED',
        error: 'คุณส่งข้อความถี่เกินไป กรุณารอสักครู่แล้วลองใหม่อีกครั้ง',
      });
    }

    // Refresh LRU position & enforce strict memory bound
    if (hits.has(ip)) hits.delete(ip);
    if (hits.size >= MAX_TRACKED_IPS) {
      const oldestKey = hits.keys().next().value;
      if (oldestKey !== undefined) hits.delete(oldestKey);
    }
    recent.push(now);
    hits.set(ip, recent);
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, maxRequests - recent.length)));
    return next();
  };
}

module.exports = { createRateLimiter };
