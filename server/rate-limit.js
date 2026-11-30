// Pick the client IP. When trustProxy is true, honour the last entry
// of X-Forwarded-For (set by the closest trusted proxy, e.g. Caddy).
// Otherwise return the direct socket address — safe default when the
// app is not behind a reverse proxy or the proxy is untrusted.
export const pickClientIp = (req, { trustProxy } = {}) => {
  if (trustProxy) {
    const forwarded = req.headers['x-forwarded-for'];
    if (forwarded) return forwarded.split(',').pop().trim();
  }
  return req.socket.remoteAddress;
};

// Whoever has one IPv6 address usually has the whole /64 block it is in, so the limits count the
// block as one address. IPv4, and IPv4 written as IPv6 (::ffff:1.2.3.4), count as they are.
export const limitKey = (ip) => {
  if (typeof ip !== 'string' || !ip.includes(':') || ip.includes('.')) return ip;
  const address = ip.split('%')[0].toLowerCase();
  const [head, tail] = address.split('::');
  const front = head ? head.split(':') : [];
  const back = tail ? tail.split(':') : [];
  const groups = tail === undefined ? front : [...front, ...Array(Math.max(0, 8 - front.length - back.length)).fill('0'), ...back];
  return `${groups.slice(0, 4).map(g => (parseInt(g, 16) || 0).toString(16)).join(':')}::/64`;
};

const TRUST_PROXY = process.env.TRUST_PROXY === 'true';
const getClientIp = (req) => limitKey(pickClientIp(req, { trustProxy: TRUST_PROXY }));

// A limiter allows `limit` requests per `windowMs` from each client IP
const limiters = [];
const createLimiter = (limit, windowMs) => {
  const hits = new Map(); // ip -> request timestamps, oldest first
  const limiter = {
    hits,
    windowMs,
    // True when this IP has used up its allowance, without counting this request
    full: (ip, now) => {
      const timestamps = hits.get(ip);
      if (!timestamps) return false;
      while (timestamps.length && timestamps[0] <= now - windowMs) timestamps.shift();
      return timestamps.length >= limit;
    },
    record: (ip, now) => {
      if (!hits.has(ip)) hits.set(ip, []);
      hits.get(ip).push(now);
    },
  };
  limiters.push(limiter);
  return limiter;
};

// True when any of the limiters is full. Otherwise counts the request against all of them,
// so a refused request never uses up allowance.
const checkLimits = (req, ...checked) => {
  const ip = getClientIp(req);
  const now = Date.now();
  if (checked.some(l => l.full(ip, now))) return true;
  checked.forEach(l => l.record(ip, now));
  return false;
};

// A school or an office can share one address, so the limits on everyday actions leave room for a
// class doing the same thing in the same minute: starting a project each, or making a backup each.
const api = createLimiter(60, 60_000);
// Backups have their own allowance. A map keeps only its newest few, so many requests can't fill the
// disk, and the backup made before an import must not be refused for a class importing together.
const backups = createLimiter(60, 60_000);
// Locking and removing a lock refuse a wrong password, and the issue tracker routes call other services
// for the visitor, so these stay tight
const proxy = createLimiter(10, 60_000);
const passwordAttempts = createLimiter(10, 60_000);
// Creating maps through the API: people and the CLI make one at a time, so this only stops
// scripts. The daily cap is generous because an office or school can share one address.
const createPerMinute = createLimiter(10, 60_000);
const createPerDay = createLimiter(500, 24 * 60 * 60_000);

export const isRateLimited = (req) => checkLimits(req, api);
export const isProxyRateLimited = (req) => checkLimits(req, proxy);
export const isBackupRateLimited = (req) => checkLimits(req, backups);
// Project passwords have their own allowance, so other calls can't use it up. An attempt is taken
// before the password is checked, so guesses sent at the same time all count. It's given back when
// the password was right, so someone who has it can work through a project's maps.
export const reservePasswordAttempt = (req) => checkLimits(req, passwordAttempts);
export const refundPasswordAttempt = (req) => { passwordAttempts.hits.get(getClientIp(req))?.pop(); };
export const isCreateRateLimited = (req) => checkLimits(req, createPerMinute, createPerDay);

// AI chat reaches the site through the MCP endpoint. A chat that runs on the servers of its
// provider shares a few addresses with everyone else using that provider, so the address is only
// a guard against floods here, and the fair limit is counted for each story map.
// The numbers, so a refusal can say which limit it was
export const MCP_LIMITS = { requests: 600, reads: 120, changes: 60, misses: 20, createMinute: 30, createDay: 2000, createSite: 5000 };
const mcpPerAddress = createLimiter(MCP_LIMITS.requests, 60_000);
const mcpReadsPerMap = createLimiter(MCP_LIMITS.reads, 60_000);
const mcpChangesPerMap = createLimiter(MCP_LIMITS.changes, 60_000);
// Looking up a story map or project that does not exist is how IDs would be guessed. Real use
// rarely does it, so this is tight, and an address over it is refused before any lookup: checking
// first would still tell a guesser which IDs exist.
const mcpMisses = createLimiter(MCP_LIMITS.misses, 60_000);
// Nothing counted for a story map can cover making new ones, so those have a higher allowance for
// each address than the site gives, and a cap for the whole site as a last guard.
const mcpCreatePerMinute = createLimiter(MCP_LIMITS.createMinute, 60_000);
const mcpCreatePerDay = createLimiter(MCP_LIMITS.createDay, 24 * 60 * 60_000);
const mcpCreateSitePerDay = createLimiter(MCP_LIMITS.createSite, 24 * 60 * 60_000);

// The same check as checkLimits, counted against any key
const checkKey = (key, ...checked) => {
  const now = Date.now();
  if (checked.some(l => l.full(key, now))) return true;
  checked.forEach(l => l.record(key, now));
  return false;
};

// Each check gives the name of the limit that was hit (a key of MCP_LIMITS), or false when the
// request is within every limit, so whoever is refused can be told which one and when to try again
export const mcpLimits = {
  // Every message to the endpoint. Refused while the address has too many failed lookups
  request: (req) => (mcpMisses.full(getClientIp(req), Date.now()) ? 'misses' : checkLimits(req, mcpPerAddress) ? 'requests' : false),
  // A lookup that found nothing
  miss: (req) => mcpMisses.record(getClientIp(req), Date.now()),
  read: (mapId) => (checkKey(mapId, mcpReadsPerMap) ? 'reads' : false),
  change: (mapId) => (checkKey(mapId, mcpChangesPerMap) ? 'changes' : false),
  create: (req) => {
    const ip = getClientIp(req);
    const now = Date.now();
    const checked = [[ip, mcpCreatePerMinute, 'createMinute'], [ip, mcpCreatePerDay, 'createDay'], ['site', mcpCreateSitePerDay, 'createSite']];
    const hit = checked.find(([key, l]) => l.full(key, now));
    if (hit) return hit[2];
    checked.forEach(([key, l]) => l.record(key, now));
    return false;
  },
};

// Clean up stale entries every 5 minutes. unref() so this timer does
// not keep the process alive on its own (matters under node --test and
// for short-lived invocations).
setInterval(() => {
  const now = Date.now();
  for (const { hits, windowMs } of limiters) {
    for (const [ip, timestamps] of hits) {
      while (timestamps.length && timestamps[0] <= now - windowMs) timestamps.shift();
      if (!timestamps.length) hits.delete(ip);
    }
  }
}, 5 * 60_000).unref();
