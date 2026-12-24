import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const RUNTIME_TOKEN_PREFIX = 'ae_rt';
const DEFAULT_TTL_SECONDS = 900; // 15 minutes
const EPHEMERAL_SECRET = randomBytes(32).toString('hex');

function signingSecret() {
  const configured = (process.env.WIDGET_TOKEN_SECRET || '').trim();
  return configured.length >= 32 ? configured : EPHEMERAL_SECRET;
}

function b64urlEncode(input) {
  return Buffer.from(input).toString('base64url');
}

function b64urlDecode(input) {
  return Buffer.from(input, 'base64url').toString('utf8');
}

function signBody(bodyB64) {
  return createHmac('sha256', signingSecret()).update(`${RUNTIME_TOKEN_PREFIX}.${bodyB64}`).digest('base64url');
}

export function issueRuntimeToken({ keyId, origin, target, mode, ttlSeconds = DEFAULT_TTL_SECONDS }) {
  const nowSec = Math.floor(Date.now() / 1000);
  const clampedTtl = Math.max(60, Math.min(3600, Number(ttlSeconds) || DEFAULT_TTL_SECONDS));
  const payload = {
    v: 1,
    alg: 'HS256',
    iss: 'pluga11y',
    aud: target === 'website' ? 'widget-website' : 'widget-pdf-epub',
    kid: String(keyId),
    org: String(origin),
    tgt: target === 'website' ? 'website' : 'pdf-epub',
    mod: mode === 'live' ? 'live' : 'test',
    jti: randomBytes(12).toString('hex'),
    iat: nowSec,
    exp: nowSec + clampedTtl,
  };
  const bodyB64 = b64urlEncode(JSON.stringify(payload));
  const sigB64 = signBody(bodyB64);
  return { token: `${RUNTIME_TOKEN_PREFIX}.${bodyB64}.${sigB64}`, expiresIn: clampedTtl, expiresAt: payload.exp * 1000 };
}

export function verifyRuntimeToken(token, { expectedOrigin, expectedAudience } = {}) {
  if (typeof token !== 'string' || token.length > 1024) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== RUNTIME_TOKEN_PREFIX) return null;
  const [, bodyB64, suppliedSig] = parts;
  if (!/^[A-Za-z0-9_-]+$/.test(bodyB64) || !/^[A-Za-z0-9_-]+$/.test(suppliedSig)) return null;
  const expectedSig = signBody(bodyB64);
  const a = Buffer.from(suppliedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  let payload;
  try {
    payload = JSON.parse(b64urlDecode(bodyB64));
  } catch {
    return null;
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload || payload.v !== 1 || payload.alg !== 'HS256' || payload.iss !== 'pluga11y') return null;
  if (!Number.isSafeInteger(payload.iat) || !Number.isSafeInteger(payload.exp) || payload.exp <= nowSec || payload.iat > nowSec + 30) return null;
  if (expectedAudience && payload.aud !== expectedAudience) return null;
  if (expectedOrigin && payload.org !== expectedOrigin) return null;
  if (typeof payload.kid !== 'string' || !payload.kid) return null;
  return payload;
}

// Zero-dependency RFC 6238 TOTP (Base32 secret, SHA-1, 6 digits, 30s window, ±1 step skew).
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function decodeBase32(input) {
  const clean = String(input || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function totpCode(secretBytes, counter) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter), 0);
  const digest = createHmac('sha1', secretBytes).update(buf).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const bin = ((digest[offset] & 0x7f) << 24) | ((digest[offset + 1] & 0xff) << 16) | ((digest[offset + 2] & 0xff) << 8) | (digest[offset + 3] & 0xff);
  return String(bin % 1000000).padStart(6, '0');
}

export function verifyTotp(code, secretBase32, windowSteps = 1) {
  if (!secretBase32) return true;
  if (typeof code !== 'string' || !/^\d{6}$/.test(code.trim())) return false;
  const secretBytes = decodeBase32(secretBase32);
  if (secretBytes.length < 10) return false;
  const supplied = Buffer.from(code.trim(), 'utf8');
  const currentStep = Math.floor(Date.now() / 30000);
  for (let delta = -windowSteps; delta <= windowSteps; delta++) {
    const expected = Buffer.from(totpCode(secretBytes, currentStep + delta), 'utf8');
    if (expected.length === supplied.length && timingSafeEqual(expected, supplied)) return true;
  }
  return false;
}
