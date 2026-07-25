/*
 * Authentication helpers (ONLINE_PLAN.md §8.1) using only Node's built-in `crypto` — no bcrypt
 * or jsonwebtoken dependency. Passwords: scrypt with a per-user salt. Tokens: compact signed
 * blobs (HMAC-SHA256 over base64url(payload)) with an expiry — a minimal JWT-shaped scheme good
 * enough for a hobby game; swap for real JWT/bcrypt if this ever needs to scale.
 */
const crypto = require('crypto');

var ACCESS_TTL = 15 * 60;             // 15 minutes
var REFRESH_TTL = 30 * 24 * 60 * 60;  // 30 days

function b64url(buf) { return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function b64urlJson(o) { return b64url(JSON.stringify(o)); }
function fromB64url(s) { return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64'); }

// ---- passwords ----
function hashPassword(password) {
  var salt = crypto.randomBytes(16).toString('hex');
  var hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return { hash: hash, salt: salt };
}
function verifyPassword(password, hash, salt) {
  if (!hash || !salt) return false;
  var got = crypto.scryptSync(String(password), salt, 64);
  var want = Buffer.from(hash, 'hex');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

// ---- tokens (payload.signature) ----
function sign(payload, secret, ttlSec) {
  var body = Object.assign({}, payload, { iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + ttlSec });
  var data = b64urlJson(body);
  var sig = b64url(crypto.createHmac('sha256', secret).update(data).digest());
  return data + '.' + sig;
}
function verify(token, secret) {
  if (!token || typeof token !== 'string' || token.indexOf('.') < 0) return null;
  var parts = token.split('.');
  if (parts.length !== 2) return null;
  var expect = b64url(crypto.createHmac('sha256', secret).update(parts[0]).digest());
  var a = Buffer.from(parts[1]), b = Buffer.from(expect);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  var payload;
  try { payload = JSON.parse(fromB64url(parts[0]).toString('utf8')); } catch (e) { return null; }
  if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return null;   // expired
  return payload;
}

function accessToken(user, secret) { return sign({ sub: user.id, typ: 'access', name: user.displayName }, secret, ACCESS_TTL); }
function refreshToken(user, secret) { return sign({ sub: user.id, typ: 'refresh' }, secret, REFRESH_TTL); }

// A public, safe view of a user (never leak hash/salt).
function publicUser(u) { return u && { id: u.id, email: u.email, displayName: u.displayName, avatar: u.avatar }; }

// Basic validation used by the register endpoint.
function validEmail(e) { return typeof e === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 120; }

module.exports = {
  hashPassword: hashPassword, verifyPassword: verifyPassword,
  sign: sign, verify: verify, accessToken: accessToken, refreshToken: refreshToken,
  publicUser: publicUser, validEmail: validEmail,
  ACCESS_TTL: ACCESS_TTL, REFRESH_TTL: REFRESH_TTL
};
