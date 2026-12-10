#!/usr/bin/env node
/**
 * Lab 09 — OWASP-minded backend controls without a framework.
 *
 * Run:  node 09-owasp/server.js
 * Try:
 *   curl -i localhost:8080/api/health
 *   curl -i -X POST localhost:8080/api/login \
 *     -H 'content-type: application/json' \
 *     -d '{"username":"demo","password":"demo-password"}'
 *
 * This is a teaching demo, not a complete security product. It shows where the
 * controls go and why. Read the PROD comments for what is still missing.
 */
"use strict";

const http = require("node:http");
const crypto = require("node:crypto");

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || "127.0.0.1";
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || "http://localhost:3000";
const SESSION_TTL_MS = 15 * 60 * 1000;
const MAX_BODY_BYTES = 16 * 1024;

// ---------------------------------------------------------------------------
// Password and session primitives
// ---------------------------------------------------------------------------

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 32);
  return Buffer.concat([salt, hash]);
}

function verifyPassword(password, stored) {
  const salt = stored.subarray(0, 16);
  const expected = stored.subarray(16);
  const actual = crypto.scryptSync(password, salt, 32);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

const DUMMY_HASH = hashPassword("not-the-password");
const users = new Map([
  ["demo", { password: hashPassword("demo-password"), role: "user" }],
  ["admin", { password: hashPassword("admin-password"), role: "admin" }],
]);

const sessions = new Map();

function createSession(username, role) {
  const id = crypto.randomBytes(32).toString("base64url");
  const session = {
    id,
    username,
    role,
    csrf: crypto.randomBytes(24).toString("base64url"),
    expiresAt: Date.now() + SESSION_TTL_MS,
  };
  sessions.set(id, session);
  return session;
}

function getSession(req) {
  const sid = parseCookies(req.headers.cookie).sid;
  if (!sid) return null;
  const session = sessions.get(sid);
  if (!session) return null;
  if (Date.now() > session.expiresAt) {
    sessions.delete(sid);
    return null;
  }
  return session;
}

setInterval(() => {
  const now = Date.now();
  for (const [id, session] of sessions) {
    if (now > session.expiresAt) sessions.delete(id);
  }
}, 60_000).unref();

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

function parseCookies(header = "") {
  const out = {};
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    out[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return out;
}

function applySecurityHeaders(req, res) {
  // WHY: defence in depth. These headers do not fix injection bugs, but they
  // reduce the impact of XSS, clickjacking, MIME sniffing, and referrer leaks.
  res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Permissions-Policy", "geolocation=(), camera=(), microphone=()");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");

  // HSTS only makes sense over HTTPS; sending it on plain HTTP is ignored by
  // browsers but signals the intent. Enable this behind TLS in production.
  if (req.socket.encrypted) {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
}

function applyCORS(req, res) {
  const origin = req.headers.origin;
  if (!origin) return true;
  if (origin !== ALLOWED_ORIGIN) return false;

  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Credentials", "true");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "content-type,x-csrf-token");
  return true;
}

function sendJSON(req, res, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Request-Id": req.requestId,
    ...headers,
  });
  res.end(body);
}

function readJSON(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("Body too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(Object.assign(new Error("Invalid JSON"), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

function requireString(value, field, { min = 1, max = 200 } = {}) {
  if (typeof value !== "string") throw Object.assign(new Error(`${field} must be a string`), { status: 400 });
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) {
    throw Object.assign(new Error(`${field} must be ${min}-${max} characters`), { status: 400 });
  }
  return trimmed;
}

// ---------------------------------------------------------------------------
// Rate limiting (in-memory, per process; use Redis in a multi-instance setup)
// ---------------------------------------------------------------------------

const buckets = new Map();

function rateLimit(key, limit, windowMs) {
  const now = Date.now();
  let bucket = buckets.get(key);
  if (!bucket || now > bucket.resetAt) {
    bucket = { count: 0, resetAt: now + windowMs };
    buckets.set(key, bucket);
  }
  bucket.count += 1;
  return {
    allowed: bucket.count <= limit,
    remaining: Math.max(0, limit - bucket.count),
    resetAt: bucket.resetAt,
  };
}

function clientIp(req) {
  // PROD: only trust X-Forwarded-For from a known proxy; otherwise it is spoofable.
  return req.socket.remoteAddress || "unknown";
}

// ---------------------------------------------------------------------------
// Data (in-memory; replace with parameterized SQL in production)
// ---------------------------------------------------------------------------

const notes = new Map();
let nextNoteId = 1;
for (const username of ["demo", "admin"]) {
  notes.set(nextNoteId, { id: nextNoteId, owner: username, title: `${username}'s first note`, body: "Replace me." });
  nextNoteId += 1;
}

// PROD: parameterized query example (never concatenate input):
//
//   const { rows } = await pool.query(
//     "SELECT id, title, body FROM notes WHERE id = $1 AND owner_id = $2",
//     [id, session.userId]
//   );
//
// String concatenation is how SQL injection happens:
//   `SELECT * FROM notes WHERE id = ${id}`   // NEVER do this

// ---------------------------------------------------------------------------
// HTML
// ---------------------------------------------------------------------------

const homePage = `<!doctype html><meta charset="utf-8"><title>OWASP lab</title>
<h1>OWASP-minded backend lab</h1>
<p>This server demonstrates security headers, CORS allowlisting, validation,
rate limiting, scrypt password hashing, HttpOnly session cookies, CSRF tokens,
authorization checks, and safe error handling.</p>
<ul>
  <li><code>POST /api/login</code> — <code>{"username":"demo","password":"demo-password"}</code></li>
  <li><code>GET /api/me</code> — session info + CSRF token</li>
  <li><code>GET /api/notes</code> — only your notes</li>
  <li><code>POST /api/notes</code> — requires <code>x-csrf-token</code></li>
  <li><code>GET /api/notes/:id</code> — ownership check (404 for other users)</li>
</ul>
<p>See <code>README.md</code> for the OWASP Top 10 mapping and the remaining gaps.</p>`;

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

const server = http.createServer(async (req, res) => {
  req.requestId = req.headers["x-request-id"] || crypto.randomUUID();
  const startedAt = process.hrtime.bigint();
  const url = new URL(req.url, `http://${req.headers.host || `${HOST}:${PORT}`}`);

  applySecurityHeaders(req, res);

  res.on("finish", () => {
    const ms = Number(process.hrtime.bigint() - startedAt) / 1e6;
    console.log(JSON.stringify({
      level: "info",
      requestId: req.requestId,
      ip: clientIp(req),
      method: req.method,
      path: url.pathname,
      status: res.statusCode,
      durationMs: Number(ms.toFixed(2)),
    }));
  });

  // CORS preflight
  if (req.method === "OPTIONS") {
    if (!applyCORS(req, res)) return sendJSON(req, res, 403, { error: "Origin not allowed" });
    res.writeHead(204, { "Content-Length": 0 });
    return res.end();
  }
  const corsOk = applyCORS(req, res);
  if (!corsOk) return sendJSON(req, res, 403, { error: "Origin not allowed" });

  try {
    // Global rate limit: 100 requests / minute / IP.
    const globalLimit = rateLimit(`global:${clientIp(req)}`, 100, 60_000);
    res.setHeader("X-RateLimit-Remaining", String(globalLimit.remaining));
    if (!globalLimit.allowed) {
      res.setHeader("Retry-After", String(Math.ceil((globalLimit.resetAt - Date.now()) / 1000)));
      return sendJSON(req, res, 429, { error: "Too many requests" });
    }

    if (req.method === "GET" && url.pathname === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Length": Buffer.byteLength(homePage) });
      return res.end(homePage);
    }

    if (req.method === "GET" && url.pathname === "/api/health") {
      return sendJSON(req, res, 200, { ok: true, uptimeSeconds: Math.round(process.uptime()) });
    }

    if (req.method === "POST" && url.pathname === "/api/login") {
      // Stricter limit for credential endpoints: 10 attempts / minute / IP.
      const loginLimit = rateLimit(`login:${clientIp(req)}`, 10, 60_000);
      if (!loginLimit.allowed) {
        res.setHeader("Retry-After", String(Math.ceil((loginLimit.resetAt - Date.now()) / 1000)));
        return sendJSON(req, res, 429, { error: "Too many login attempts" });
      }

      const body = await readJSON(req);
      const username = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
      const password = typeof body.password === "string" ? body.password : "";
      const user = users.get(username);

      // WHY: always run a password check, even for unknown users, to reduce
      // timing differences that reveal whether an account exists.
      const valid = verifyPassword(password, user ? user.password : DUMMY_HASH);
      if (!user || !valid) {
        return sendJSON(req, res, 401, { error: "Invalid username or password" }, { "WWW-Authenticate": "Bearer" });
      }

      const session = createSession(username, user.role);
      const cookie = [
        `sid=${session.id}`,
        "HttpOnly",
        "SameSite=Strict",
        "Path=/",
        `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
        // "Secure", // enable behind HTTPS
      ].join("; ");

      return sendJSON(req, res, 200, { user: username, csrfToken: session.csrf }, { "Set-Cookie": cookie });
    }

    const session = getSession(req);

    if (req.method === "POST" && url.pathname === "/api/logout") {
      if (session) sessions.delete(session.id);
      return sendJSON(req, res, 200, { ok: true }, { "Set-Cookie": "sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0" });
    }

    if (req.method === "GET" && url.pathname === "/api/me") {
      if (!session) return sendJSON(req, res, 401, { error: "Not authenticated" });
      return sendJSON(req, res, 200, { username: session.username, role: session.role, csrfToken: session.csrf });
    }

    if (url.pathname === "/api/notes" || url.pathname.startsWith("/api/notes/")) {
      if (!session) return sendJSON(req, res, 401, { error: "Not authenticated" });

      // CSRF: cookie auth means the browser sends the cookie automatically.
      // Require a secret header that a cross-site form cannot set.
      if (req.method !== "GET") {
        const token = req.headers["x-csrf-token"];
        if (!token || token !== session.csrf) {
          return sendJSON(req, res, 403, { error: "Invalid CSRF token" });
        }
      }

      if (req.method === "GET" && url.pathname === "/api/notes") {
        const own = [...notes.values()].filter((note) => note.owner === session.username);
        return sendJSON(req, res, 200, { data: own });
      }

      if (req.method === "POST" && url.pathname === "/api/notes") {
        const body = await readJSON(req);
        const title = requireString(body.title, "title", { min: 1, max: 120 });
        const text = requireString(body.body, "body", { min: 1, max: 2000 });
        const note = { id: nextNoteId++, owner: session.username, title, body: text };
        notes.set(note.id, note);
        return sendJSON(req, res, 201, { data: note });
      }

      const idMatch = url.pathname.match(/^\/api\/notes\/(\d+)$/);
      if (req.method === "GET" && idMatch) {
        const note = notes.get(Number(idMatch[1]));
        // WHY: return 404, not 403, when the note exists but belongs to someone
        // else. This avoids leaking which ids exist (IDOR defence).
        if (!note || note.owner !== session.username) {
          return sendJSON(req, res, 404, { error: "Note not found" });
        }
        return sendJSON(req, res, 200, { data: note });
      }

      return sendJSON(req, res, 405, { error: "Method not allowed" });
    }

    return sendJSON(req, res, 404, { error: "Not found" });
  } catch (error) {
    // PROD: log the full error with requestId, alert on 5xx, and never return
    // stack traces, SQL errors, or file paths to the client.
    console.error(JSON.stringify({
      level: "error",
      requestId: req.requestId,
      message: error.message,
      stack: process.env.NODE_ENV === "production" ? undefined : error.stack,
    }));
    if (res.headersSent) return res.destroy();
    const status = error.status || 500;
    return sendJSON(req, res, status, { error: status === 500 ? "Internal server error" : error.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`OWASP lab on http://${HOST}:${PORT}`);
  console.log("Users: demo/demo-password, admin/admin-password");
  console.log(`CORS allowlist: ${ALLOWED_ORIGIN}`);
});
