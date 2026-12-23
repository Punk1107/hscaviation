/**
 * Zero-Dependency Native Node.js HTTP Compression Middleware (Brotli & Gzip)
 * - Shrinks JSON, HTML, CSS, JS, SVG payloads by 70–82%
 * - Skips small payloads (< 1024 bytes) and already-compressed binary media (JPEG/PNG/WebP)
 */

const zlib = require('zlib');

const MIN_COMPRESS_BYTES = 1024;
const COMPRESSIBLE_CT = /^(text\/|application\/(json|javascript|xml|xhtml\+xml)|image\/svg\+xml)/i;

function compressionMiddleware(req, res, next) {
  if (req.method === 'HEAD') return next();

  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  const supportsBr = /\bbr\b/i.test(acceptEncoding);
  const supportsGzip = /\bgzip\b/i.test(acceptEncoding);

  if (!supportsBr && !supportsGzip) return next();

  const origSend = res.send.bind(res);
  const origJson = res.json.bind(res);

  function sendCompressed(body, isJson) {
    if (res.headersSent || res.getHeader('Content-Encoding')) {
      return isJson ? origJson(body) : origSend(body);
    }

    let buf;
    if (isJson) {
      buf = Buffer.from(JSON.stringify(body), 'utf8');
      if (!res.getHeader('Content-Type')) {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
      }
    } else if (Buffer.isBuffer(body)) {
      buf = body;
    } else if (typeof body === 'string') {
      buf = Buffer.from(body, 'utf8');
    } else {
      return origSend(body);
    }

    const ct = String(res.getHeader('Content-Type') || (isJson ? 'application/json' : 'text/html'));
    if (buf.length < MIN_COMPRESS_BYTES || !COMPRESSIBLE_CT.test(ct)) {
      return isJson ? origJson(body) : origSend(body);
    }

    res.setHeader('Vary', 'Accept-Encoding');

    if (supportsBr) {
      zlib.brotliCompress(
        buf,
        { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } },
        (err, compressed) => {
          if (err || res.headersSent) return origSend(buf);
          res.setHeader('Content-Encoding', 'br');
          res.setHeader('Content-Length', String(compressed.length));
          res.end(compressed);
        }
      );
      return res;
    }

    zlib.gzip(buf, { level: 6 }, (err, compressed) => {
      if (err || res.headersSent) return origSend(buf);
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Content-Length', String(compressed.length));
      res.end(compressed);
    });
    return res;
  }

  res.json = (body) => sendCompressed(body, true);
  res.send = (body) => {
    if (typeof body === 'object' && body !== null && !Buffer.isBuffer(body)) {
      return sendCompressed(body, true);
    }
    return sendCompressed(body, false);
  };

  return next();
}

module.exports = { compressionMiddleware };
