/**
 * In-memory rate limiter for the public legacy migration endpoint.
 * Enforces both per-(IP, email) and IP-wide limits, prunes expired entries,
 * and bounds Map growth without resetting active rate-limit windows.
 */
export function createMigrateRateLimiter({
  windowMs = 15 * 60 * 1000,
  maxAttempts = 10,
  ipMaxAttempts = 30,
  maxEntries = 10_000,
  now = () => Date.now(),
} = {}) {
  const pairAttempts = new Map();
  const ipAttempts = new Map();

  function pruneExpired(map, currentMs) {
    for (const [k, entry] of map.entries()) {
      if (currentMs > entry.resetAt) {
        map.delete(k);
      }
    }
  }

  function evictIfNeeded(map, currentMs) {
    if (map.size < maxEntries) return;
    pruneExpired(map, currentMs);
    while (map.size >= maxEntries) {
      const oldestKey = map.keys().next().value;
      if (oldestKey === undefined) break;
      map.delete(oldestKey);
    }
  }

  function checkAndIncrement(map, key, limit, currentMs) {
    const entry = map.get(key);
    if (!entry || currentMs > entry.resetAt) {
      evictIfNeeded(map, currentMs);
      map.set(key, { count: 1, resetAt: currentMs + windowMs });
      return true;
    }

    if (entry.count >= limit) {
      return false;
    }

    entry.count += 1;
    return true;
  }

  const middleware = (req, res, next) => {
    const currentMs = now();
    const ip = req.ip || req.socket?.remoteAddress || "unknown";
    const email =
      typeof req.body?.email === "string"
        ? req.body.email.trim().toLowerCase()
        : "";
    const pairKey = `${ip}:${email}`;
    const ipKey = `ip:${ip}`;

    // Periodic pruning when maps accumulate entries
    if (pairAttempts.size > 100) pruneExpired(pairAttempts, currentMs);
    if (ipAttempts.size > 100) pruneExpired(ipAttempts, currentMs);

    const ipAllowed = checkAndIncrement(ipAttempts, ipKey, ipMaxAttempts, currentMs);
    if (!ipAllowed) {
      return res.status(429).json({
        message: "Too many login attempts. Please try again later.",
      });
    }

    const pairAllowed = checkAndIncrement(
      pairAttempts,
      pairKey,
      maxAttempts,
      currentMs
    );
    if (!pairAllowed) {
      return res.status(429).json({
        message: "Too many login attempts. Please try again later.",
      });
    }

    return next();
  };

  middleware._stores = { pairAttempts, ipAttempts, pruneExpired };
  return middleware;
}
