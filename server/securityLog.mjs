import { appendFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_LOG_BYTES = 10 * 1024 * 1024;
const REDACTED_KEYS = /^(password|pass|token|runtimeToken|apiKey|api_key|secret|authorization|cookie|set-cookie|csrf|hash|salt|totp|mfa|data|image|base64|content)$/i;
const SECRET_VALUE = /(ae_(?:live|test)_[a-f0-9]{16,}|ae_rt\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|AIza[0-9A-Za-z_-]{20,}|AQ\.[0-9A-Za-z_-]{20,}|sk-[0-9A-Za-z_-]{20,}|rzp_(?:live|test)_[0-9A-Za-z]{8,})/g;

let lastAlertAt = new Map();

function logFilePath() {
  const base = process.env.PLATFORM_DATA_DIR || fileURLToPath(new URL('../.local/', import.meta.url));
  return path.join(base, 'security.log');
}

export function sanitizeValue(value, depth = 0) {
  if (depth > 4) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string') {
    return value.replace(SECRET_VALUE, '[REDACTED]').slice(0, 240);
  }
  if (Array.isArray(value)) {
    return value.slice(0, 12).map(item => sanitizeValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      if (REDACTED_KEYS.test(key)) out[key] = '[REDACTED]';
      else out[key] = sanitizeValue(val, depth + 1);
    }
    return out;
  }
  return String(value).slice(0, 120);
}

export function safeJsonParse(rawText) {
  return JSON.parse(rawText, (key, value) => {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') return undefined;
    return value;
  });
}

function isSafeWebhookUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'https:' || url.username || url.password) return false;
    const h = url.hostname.toLowerCase();
    if (['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0'].includes(h)) return false;
    if (/^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)) return false;
    if (h.endsWith('.local') || h.endsWith('.internal')) return false;
    return true;
  } catch {
    return false;
  }
}

function maybeAlertWebhook(entry) {
  const webhook = process.env.SECURITY_ALERT_WEBHOOK_URL;
  if (!webhook || !['high', 'critical'].includes(entry.severity)) return;
  if (!isSafeWebhookUrl(webhook)) return;
  const now = Date.now();
  const prev = lastAlertAt.get(entry.event) || 0;
  // Throttle identical alerts (default 5 min) to prevent alert fatigue / webhook floods.
  const cooldownMs = Math.max(10000, Number(process.env.SECURITY_ALERT_COOLDOWN_MS) || 300000);
  if (now - prev < cooldownMs) return;
  lastAlertAt.set(entry.event, now);
  fetch(webhook, {
    method: 'POST',
    signal: AbortSignal.timeout(5000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: `[pluga11y security] ${entry.severity.toUpperCase()} ${entry.event}`, ...entry }),
  }).catch(() => {});
}

export function logSecurityEvent(event, { severity = 'info', ip = '', route = '', method = '', reason = '', meta = {} } = {}) {
  const entry = {
    ts: new Date().toISOString(),
    event: String(event).slice(0, 64),
    severity,
    ip: sanitizeValue(ip),
    method: String(method || '').slice(0, 10),
    route: sanitizeValue(route),
    reason: sanitizeValue(reason),
    meta: sanitizeValue(meta),
  };
  if (process.env.SECURITY_LOG_STDERR !== 'false' && severity !== 'info') {
    console.warn(JSON.stringify(entry));
  }
  const target = logFilePath();
  const line = JSON.stringify(entry) + '\n';
  try {
    const dir = path.dirname(target);
    if (existsSync(dir)) {
      const size = existsSync(target) ? statSync(target).size : 0;
      if (size <= MAX_LOG_BYTES) appendFileSync(target, line, { mode: 0o600 });
    }
  } catch { /* Never break live traffic on log write errors. */ }
  maybeAlertWebhook(entry);
  return entry;
}
