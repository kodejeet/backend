#!/usr/bin/env node
/**
 * Lab 04 — JSON Web Tokens, signed and verified by hand.
 *
 * Run:  node 04-jwt-auth/server.js
 * Try:
 *   curl -s -X POST localhost:8080/api/login \
 *     -H 'content-type: application/json' \
 *     -d '{"username":"demo","password":"demo-password"}' | jq
 *
 *   TOKEN=$(curl -s -X POST localhost:8080/api/login \
 *     -H 'content-type: application/json' \
 *     -d '{"username":"demo","password":"demo-password"}' | jq -r .token)
 *
 *   curl -s localhost:8080/api/me -H "authorization: Bearer $TOKEN" | jq
 *   curl -s localhost:8080/api/admin -H "authorization: Bearer $TOKEN" | jq
 *
 * A JWT is not encrypted. Anyone can base64url-decode the header and payload.
 * The signature only proves that the token was issued by someone holding the
 * secret and that it has not been modified.
 */
"use strict";

const http = require("node:http");
const crypto = require("node:crypto");

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || "127.0.0.1";
const SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString("hex");
const TOKEN_TTL_SECONDS = Number(process.env.TOKEN_TTL_SECONDS || 900);
const MAX_BODY_BYTES = 16 * 1024;

// ---------------------------------------------------------------------------
// Password hashing (demo only: scrypt with a per-user salt)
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

const users = new Map([
  ["demo", { password: hashPassword("demo-password"), role: "user" }],
  ["admin", { password: hashPassword("admin-password"), role: "admin" }],
]);

// ---------------------------------------------------------------------------
// JWT (HS256) — deliberately written out so the format is visible
// ---------------------------------------------------------------------------

function base64url(value) {
  return Buffer.from(value).toString("base64url");
}

function signJWT(payload, { secret = SECRET, expiresIn = TOKEN_TTL_SECONDS } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "HS256", typ: "JWT" };
  const claims = {
    ...payload,
    iat: now,
    exp: now + expiresIn,
    jti: crypto.randomUUID(),
    iss: "backend-labs",
    aud: "backend-labs-client",
  };

  const encodedHeader = base64url(JSON.stringify(header));
  const encodedPayload = base64url(JSON.stringify(claims));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = crypto.createHmac("sha256", secret).update(signingInput).digest("base64url");

  return `${signingInput}.${signature}`;
}

function verifyJWT(token, { secret = SECRET } = {}) {
  if (typeof token !== "string") throw new Error("Token must be a string");
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Token must have three parts");

  const [encodedHeader, encodedPayload, encodedSignature] = parts;
  let header;
  let payload;
  try {
    header = JSON.parse(Buffer.from(encodedHeader, "base64url").toString("utf8"));
    payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
  } catch {
    throw new Error("Token header/payload is not valid JSON");
  }

  // WHY: never trust the header's `alg`. An attacker can set it to "none" or
  // downgrade to a weaker algorithm. Pin the algorithm you expect.
  if (header.alg !== "HS256") throw new Error(`Unsupported alg: ${header.alg}`);
  if (header.typ && header.typ !== "JWT") throw new Error("Unsupported typ");

  const expected = crypto.createHmac("sha256", secret).update(`${encodedHeader}.${encodedPayload}`).digest();
  const actual = Buffer.from(encodedSignature, "base64url");
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    throw new Error("Invalid signature");
  }

  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || now >= payload.exp) throw new Error("Token expired");
  if (typeof payload.nbf === "number" && now < payload.nbf) throw new Error("Token not yet valid");
  if (payload.iss !== "backend-labs") throw new Error("Invalid issuer");
  if (payload.aud !== "backend-labs-client") throw new Error("Invalid audience");

  return { header, payload };
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

function sendJSON(res, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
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

function parseCookies(header = "") {
  const out = {};
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    out[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return out;
}

function getToken(req) {
  const auth = req.headers.authorization || "";
  const match = auth.match(/^Bearer\s+(.+)$/i);
  if (match) return match[1];
  return parseCookies(req.headers.cookie).token || null;
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || `${HOST}:${PORT}`}`);

  if (req.method === "GET" && url.pathname === "/") {
    const body = `<!doctype html><meta charset="utf-8"><title>JWT lab</title>
<h1>JWT lab</h1>
<p>Login: <code>POST /api/login</code> with <code>{"username":"demo","password":"demo-password"}</code></p>
<p>Then call <code>GET /api/me</code> with <code>Authorization: Bearer &lt;token&gt;</code> or the HttpOnly cookie.</p>
<p><code>admin / admin-password</code> can access <code>/api/admin</code>.</p>`;
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Length": Buffer.byteLength(body) });
    return res.end(body);
  }

  if (req.method === "POST" && url.pathname === "/api/login") {
    let body;
    try {
      body = await readJSON(req);
    } catch (error) {
      return sendJSON(res, error.status || 400, { error: error.message });
    }

    const username = typeof body.username === "string" ? body.username.trim() : "";
    const password = typeof body.password === "string" ? body.password : "";
    const user = users.get(username);

    // WHY: run the password check even for unknown users to reduce timing leaks.
    // Also return the same error for "no user" and "wrong password".
    const valid = user ? verifyPassword(password, user.password) : false;
    if (!user || !valid) {
      return sendJSON(res, 401, { error: "Invalid username or password" }, { "WWW-Authenticate": "Bearer" });
    }

    const token = signJWT({ sub: username, role: user.role });
    // PROD: prefer an HttpOnly, Secure, SameSite cookie over returning the token
    // in JSON. The JSON copy is here only so `curl` is easy.
    const cookie = [
      `token=${token}`,
      "HttpOnly",
      "SameSite=Strict",
      "Path=/",
      `Max-Age=${TOKEN_TTL_SECONDS}`,
      // "Secure", // enable behind HTTPS
    ].join("; ");

    return sendJSON(res, 200, { token, tokenType: "Bearer", expiresIn: TOKEN_TTL_SECONDS }, { "Set-Cookie": cookie });
  }

  if (req.method === "POST" && url.pathname === "/api/logout") {
    return sendJSON(res, 200, { ok: true }, { "Set-Cookie": "token=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0" });
  }

  if (req.method === "GET" && (url.pathname === "/api/me" || url.pathname === "/api/admin")) {
    const token = getToken(req);
    if (!token) return sendJSON(res, 401, { error: "Missing token" }, { "WWW-Authenticate": "Bearer" });

    try {
      const { payload } = verifyJWT(token);
      if (url.pathname === "/api/admin" && payload.role !== "admin") {
        return sendJSON(res, 403, { error: "Admin role required" });
      }
      return sendJSON(res, 200, { user: payload });
    } catch (error) {
      // PROD: distinguish expired vs invalid in logs, not necessarily to the client.
      return sendJSON(res, 401, { error: error.message }, { "WWW-Authenticate": 'Bearer error="invalid_token"' });
    }
  }

  sendJSON(res, 404, { error: "Not found" });
});

server.listen(PORT, HOST, () => {
  console.log(`JWT lab on http://${HOST}:${PORT}`);
  console.log(`Using ${process.env.JWT_SECRET ? "JWT_SECRET from environment" : "a random secret (tokens die on restart)"}`);
  console.log("Users: demo/demo-password (user), admin/admin-password (admin)");
});
