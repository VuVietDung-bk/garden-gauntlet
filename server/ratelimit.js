/*
 * Anti-abuse rate limiting (ONLINE_PLAN.md §9, §15.4). Zero deps, all in-RAM — fits the
 * no-install ethos and is enough for a single stateful node (the only kind WS needs anyway).
 *
 * Two shapes:
 *   - slidingWindow({limit, windowMs}) -> hit(key): fixed-window counter keyed by e.g. client IP,
 *     for REST auth brute-force (login/register). Returns true when allowed, false when over.
 *   - tokenBucket({capacity, windowMs}) -> { create(), take(bucket) }: per-connection burst
 *     limiter for WS intents (capacity tokens, refilled to full over windowMs).
 */

// Fixed-window counter. Cheap and predictable; prunes stale keys lazily on each hit.
function slidingWindow(opts) {
  var limit = opts.limit, windowMs = opts.windowMs;
  var map = new Map();                 // key -> { count, resetAt }
  var lastSweep = 0;
  function hit(key) {
    var now = Date.now();
    // occasional sweep so the map can't grow without bound under many distinct keys
    if (now - lastSweep > windowMs) {
      lastSweep = now;
      map.forEach(function (v, k) { if (v.resetAt <= now) map.delete(k); });
    }
    var e = map.get(key);
    if (!e || e.resetAt <= now) { e = { count: 0, resetAt: now + windowMs }; map.set(key, e); }
    e.count += 1;
    return e.count <= limit;
  }
  return { hit: hit };
}

// Token bucket: `capacity` tokens, refilled linearly to full over `windowMs`. One bucket per
// connection (state is a tiny plain object stored on the ws), so no keying/pruning needed.
function tokenBucket(opts) {
  var capacity = opts.capacity, windowMs = opts.windowMs;
  var perMs = capacity / windowMs;
  function create() { return { tokens: capacity, last: Date.now() }; }
  function take(b) {
    var now = Date.now();
    b.tokens = Math.min(capacity, b.tokens + (now - b.last) * perMs);
    b.last = now;
    if (b.tokens >= 1) { b.tokens -= 1; return true; }
    return false;
  }
  return { create: create, take: take };
}

// Best-effort client IP: trust x-forwarded-for's first hop when behind a proxy (Fly/Railway/
// Render), else the socket address. (Spoofable without a trusted proxy, but good enough to slow
// brute force; pair with HTTPS/WSS + a real proxy in prod.)
function clientIp(req) {
  var xff = req.headers && req.headers['x-forwarded-for'];
  if (xff) return String(xff).split(',')[0].trim();
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

module.exports = { slidingWindow: slidingWindow, tokenBucket: tokenBucket, clientIp: clientIp };
