import { logSecurityEvent } from './securityLog.mjs';

const ALLOWED_METHODS = new Set(['GET', 'HEAD', 'POST', 'OPTIONS']);
const MAX_URL_LENGTH = 2048;
const WINDOW_MS = 60 * 1000;
const BAN_WINDOW_MS = 5 * 60 * 1000;
const MAX_STRIKES_BEFORE_BAN = 10;

// Carefully tuned high-confidence attack signatures to avoid blocking legitimate
// accessibility tools, assistive technologies, or normal page queries.
const BLOCKED_PATH_RE = /(?:^|\/)(?:\.env(?:\.|$)|\.git(?:\/|$)|\.local(?:\/|$)|\.htaccess$|\.htpasswd$|admin-auth\.json$|platform\.json$|security\.log$|node_modules(?:\/|$)|wp-admin(?:\/|$)|wp-login\.php$|phpmyadmin(?:\/|$)|cgi-bin(?:\/|$))/i;
const TRAVERSAL_RE = /(?:\.\.[\\/]|%2e%2e|%252e%252e|\0|%00)/i;
const ATTACK_QUERY_RE = /(?:\bunion\s+(?:all\s+)?select\b|'\s*or\s+['"]?\d+['"]?\s*=\s*['"]?\d+|--\s*$|;\s*(?:drop|delete|insert|update|alter)\s+|<\s*script\b|javascript:|vbscript:|\bon(?:error|load|click|mouseover)\s*=|\$\(|`\s*cat\b|;\s*(?:cat|curl|wget|nc|bash|sh)\s+|169\.254\.169\.254|metadata\.google\.internal|xp_cmdshell)/i;

const buckets = new Map();
const strikes = new Map();
const bans = new Map();

export function getClientIp(req) {
  const socketIp = req.socket?.remoteAddress || 'unknown';
  if (process.env.TRUST_PROXY === 'true') {
    if (process.env.TRUST_CLOUDFLARE === 'true') {
      const cfIp = req.headers['cf-connecting-ip'];
      if (typeof cfIp === 'string' && /^[a-fA-F0-9:.]{3,45}$/.test(cfIp.trim())) return cfIp.trim();
    }
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string') {
      const first = xff.split(',')[0].trim();
      if (/^[a-fA-F0-9:.]{3,45}$/.test(first)) return first;
    }
  }
  return socketIp;
}

function consumeRate(key, limit, windowMs = WINDOW_MS) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || now - b.since >= windowMs) {
    b = { since: now, count: 0 };
    buckets.set(key, b);
  }
  b.count++;
  if (buckets.size > 4000) {
    for (const [k, v] of buckets) if (now - v.since >= windowMs) buckets.delete(k);
  }
  return { allowed: b.count <= limit, remaining: Math.max(0, limit - b.count), resetMs: Math.max(0, windowMs - (now - b.since)) };
}

function recordStrike(ip, route, reason) {
  const now = Date.now();
  let s = strikes.get(ip);
  if (!s || now - s.since >= BAN_WINDOW_MS) {
    s = { since: now, count: 0 };
    strikes.set(ip, s);
  }
  s.count++;
  if (s.count >= MAX_STRIKES_BEFORE_BAN) {
    const banMs = Math.max(60000, Number(process.env.WAF_BAN_MS) || 15 * 60 * 1000);
    bans.set(ip, now + banMs);
    strikes.delete(ip);
    logSecurityEvent('waf.ip_temp_banned', { severity: 'high', ip, route, reason, meta: { banMs } });
  }
}

export function isTemporarilyBanned(ip) {
  const until = bans.get(ip);
  if (!until) return 0;
  const remaining = until - Date.now();
  if (remaining <= 0) { bans.delete(ip); return 0; }
  return Math.ceil(remaining / 1000);
}

/**
 * In-process WAF inspection executed before routing.
 * Returns true if the request was blocked and a response has already been sent.
 */
export function runWaf(req, res, { json }) {
  const ip = getClientIp(req);
  const rawUrl = String(req.url || '');
  const method = String(req.method || '');

  const bannedSec = isTemporarilyBanned(ip);
  if (bannedSec > 0) {
    res.setHeader('Retry-After', String(bannedSec));
    json(res, 429, { error: 'Too many invalid requests. Try again later.' });
    return true;
  }

  if (!ALLOWED_METHODS.has(method)) {
    logSecurityEvent('waf.method_blocked', { severity: 'medium', ip, method, route: rawUrl.slice(0, 120) });
    json(res, 405, { error: 'Method not allowed.' });
    return true;
  }

  if (rawUrl.length > MAX_URL_LENGTH || rawUrl.includes('\0')) {
    recordStrike(ip, rawUrl.slice(0, 80), 'url_limit_or_null');
    logSecurityEvent('waf.blocked', { severity: 'medium', ip, method, route: rawUrl.slice(0, 120), reason: 'url_limit_or_null' });
    json(res, 400, { error: 'Malformed request URL.' });
    return true;
  }

  let decodedUrl = rawUrl;
  try {
    decodedUrl = decodeURIComponent(rawUrl);
  } catch {
    recordStrike(ip, rawUrl.slice(0, 80), 'malformed_encoding');
    logSecurityEvent('waf.blocked', { severity: 'medium', ip, method, route: rawUrl.slice(0, 120), reason: 'malformed_encoding' });
    json(res, 400, { error: 'Malformed request encoding.' });
    return true;
  }

  const [pathPart, queryPart = ''] = rawUrl.split('?');
  let decodedPath = pathPart;
  let decodedQuery = queryPart.replace(/\+/g, ' ');
  try { decodedPath = decodeURIComponent(pathPart); } catch { /* already handled */ }
  try { decodedQuery = decodeURIComponent(decodedQuery); } catch { /* already handled */ }

  if (TRAVERSAL_RE.test(rawUrl) || TRAVERSAL_RE.test(decodedUrl) || BLOCKED_PATH_RE.test(decodedPath)) {
    recordStrike(ip, decodedPath.slice(0, 80), 'traversal_or_sensitive_path');
    logSecurityEvent('waf.blocked', { severity: 'high', ip, method, route: decodedPath.slice(0, 120), reason: 'traversal_or_sensitive_path' });
    json(res, 403, { error: 'Forbidden.' });
    return true;
  }

  if (queryPart && (ATTACK_QUERY_RE.test(queryPart) || ATTACK_QUERY_RE.test(decodedQuery))) {
    recordStrike(ip, decodedPath.slice(0, 80), 'attack_signature_query');
    logSecurityEvent('waf.blocked', { severity: 'high', ip, method, route: decodedPath.slice(0, 120), reason: 'attack_signature_query' });
    json(res, 403, { error: 'Request blocked by security policy.' });
    return true;
  }

  // Global per-IP flood limiter (generous ceiling so screen readers and normal browsing never block).
  const globalLimit = Math.max(60, Number(process.env.WAF_GLOBAL_RATE_MAX) || 300);
  const globalCheck = consumeRate(`global:${ip}`, globalLimit);
  if (!globalCheck.allowed) {
    res.setHeader('Retry-After', String(Math.ceil(globalCheck.resetMs / 1000) || 60));
    logSecurityEvent('rate_limit.triggered', { severity: 'medium', ip, method, route: decodedPath.slice(0, 120), reason: 'global_flood' });
    json(res, 429, { error: 'Too many requests. Please slow down.' });
    return true;
  }

  // Dedicated rate limit on widget validation to hinder automated key enumeration.
  if (decodedPath === '/api/widget/validate') {
    const valLimit = Math.max(30, Number(process.env.WAF_VALIDATE_RATE_MAX) || 120);
    const valCheck = consumeRate(`validate:${ip}`, valLimit);
    if (!valCheck.allowed) {
      res.setHeader('Retry-After', String(Math.ceil(valCheck.resetMs / 1000) || 60));
      logSecurityEvent('rate_limit.triggered', { severity: 'medium', ip, method, route: decodedPath, reason: 'validate_rate' });
      json(res, 429, { error: 'Validation rate limit exceeded. Retry shortly.' });
      return true;
    }
  }

  return false;
}

export function resetWafForTests() {
  buckets.clear();
  strikes.clear();
  bans.clear();
}

setInterval(() => {
  const now = Date.now();
  for (const [k, v] of buckets) if (now - v.since >= WINDOW_MS) buckets.delete(k);
  for (const [k, v] of strikes) if (now - v.since >= BAN_WINDOW_MS) strikes.delete(k);
  for (const [k, v] of bans) if (now >= v) bans.delete(k);
}, 60000).unref();
