// ============================================================
// A very small "too many requests" limiter (no extra package).
// Counts hits per key (a user id, a guest token, an IP address...)
// inside a time window kept in memory.
//
//   const limiter = createLimiter({ windowMs: 60000, max: 20 });
//   const r = limiter.hit('user:5');      // { ok: true }  or  { ok: false, retryAfterSec: 12 }
//
// Memory only: it resets when the server restarts. That is fine for
// stopping spam; it is not a security boundary.
// ============================================================
function createLimiter({ windowMs, max }) {
  const hits = new Map();           // key -> { count, resetAt }

  // Forget old keys now and then so the Map cannot grow forever.
  const cleaner = setInterval(() => {
    const now = Date.now();
    for (const [key, h] of hits) if (h.resetAt <= now) hits.delete(key);
  }, Math.max(windowMs, 60 * 1000));
  cleaner.unref();                  // do not keep the process alive just for this

  return {
    hit(key) {
      const now = Date.now();
      let h = hits.get(key);
      if (!h || h.resetAt <= now) {
        h = { count: 0, resetAt: now + windowMs };
        hits.set(key, h);
      }
      h.count += 1;
      if (h.count > max) {
        return { ok: false, retryAfterSec: Math.max(1, Math.ceil((h.resetAt - now) / 1000)) };
      }
      return { ok: true };
    },
  };
}

module.exports = { createLimiter };
