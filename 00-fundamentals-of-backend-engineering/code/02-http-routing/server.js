#!/usr/bin/env node
/**
 * Lab 02 — HTTP routing, serialization, and validation without a framework.
 *
 * Run:  node 02-http-routing/server.js
 * Try:
 *   curl -s localhost:8080/health | jq
 *   curl -s 'localhost:8080/api/books?author=martin' | jq
 *   curl -s -X POST localhost:8080/api/books \
 *     -H 'content-type: application/json' \
 *     -d '{"title":"Designing Data-Intensive Applications","author":"Kleppmann"}'
 *
 * The point is not to replace Express. It is to see what a router, a body
 * parser, and a serializer actually do, so framework behaviour stops feeling
 * like magic.
 */
"use strict";

const http = require("node:http");
const { URL } = require("node:url");
const { randomUUID } = require("node:crypto");

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || "127.0.0.1";
const MAX_BODY_BYTES = 64 * 1024;

let books = [
  { id: 1, title: "Eloquent JavaScript", author: "Marijn Haverbeke", year: 2018 },
  { id: 2, title: "You Don't Know JS", author: "Kyle Simpson", year: 2015 },
  { id: 3, title: "Clean Code", author: "Robert C. Martin", year: 2008 },
];
let nextId = 4;

/** A tiny route table: method + path pattern -> handler. */
const routes = [];

function route(method, path, handler) {
  const keys = [];
  const pattern = path.replace(/:([A-Za-z0-9_]+)/g, (_, key) => {
    keys.push(key);
    return "([^/]+)";
  });
  routes.push({ method, regex: new RegExp(`^${pattern}$`), keys, handler });
}

function match(method, pathname) {
  for (const entry of routes) {
    const result = entry.regex.exec(pathname);
    if (!result) continue;
    if (entry.method !== method) continue;
    const params = Object.fromEntries(entry.keys.map((key, i) => [key, decodeURIComponent(result[i + 1])]));
    return { entry, params };
  }
  // Distinguish 404 from 405: does the path exist under another method?
  const allowed = routes.filter((entry) => entry.regex.test(pathname)).map((entry) => entry.method);
  return { allowed };
}

function sendJSON(req, res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Request-Id": req.requestId,
  });
  res.end(body);
}

function sendError(req, res, status, code, message, extra = {}) {
  // WHY: a stable error shape is part of your API contract. Do not leak stack
  // traces or database errors to clients; log those server-side instead.
  sendJSON(req, res, status, { error: { code, message, ...extra } });
}

function readJSON(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("Request body too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) return resolve({});
      const raw = Buffer.concat(chunks).toString("utf8");
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error("Body must be valid JSON"), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

function requireString(value, field, { min = 1, max = 200 } = {}) {
  if (typeof value !== "string") {
    throw Object.assign(new Error(`${field} must be a string`), { status: 400 });
  }
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) {
    throw Object.assign(new Error(`${field} must be ${min}-${max} characters`), { status: 400 });
  }
  return trimmed;
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

route("GET", "/health", (req, res) => {
  sendJSON(req, res, 200, { status: "ok", uptimeSeconds: Math.round(process.uptime()) });
});

route("GET", "/api/books", (req, res, { url }) => {
  const author = (url.searchParams.get("author") || "").toLowerCase();
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit") || 20), 1), 100);
  const offset = Math.max(Number(url.searchParams.get("offset") || 0), 0);

  const filtered = author
    ? books.filter((book) => book.author.toLowerCase().includes(author))
    : books;

  // WHY: return pagination metadata so clients do not guess whether more data
  // exists. A real API might use cursor pagination instead of offset.
  sendJSON(req, res, 200, {
    data: filtered.slice(offset, offset + limit),
    pagination: { total: filtered.length, limit, offset },
  });
});

route("GET", "/api/books/:id", (req, res, { params }) => {
  const book = books.find((item) => item.id === Number(params.id));
  if (!book) return sendError(req, res, 404, "BOOK_NOT_FOUND", "No book with that id");
  sendJSON(req, res, 200, { data: book });
});

route("POST", "/api/books", async (req, res) => {
  if (!req.headers["content-type"]?.includes("application/json")) {
    return sendError(req, res, 415, "UNSUPPORTED_MEDIA_TYPE", "Use Content-Type: application/json");
  }

  const body = await readJSON(req);
  const title = requireString(body.title, "title", { min: 1, max: 200 });
  const author = requireString(body.author, "author", { min: 1, max: 120 });
  const year = body.year === undefined ? null : Number(body.year);
  if (year !== null && (!Number.isInteger(year) || year < 1400 || year > 2100)) {
    return sendError(req, res, 400, "INVALID_YEAR", "year must be an integer between 1400 and 2100");
  }

  const book = { id: nextId++, title, author, year };
  books.push(book);
  res.setHeader("Location", `/api/books/${book.id}`);
  sendJSON(req, res, 201, { data: book });
});

route("PATCH", "/api/books/:id", async (req, res, { params }) => {
  const book = books.find((item) => item.id === Number(params.id));
  if (!book) return sendError(req, res, 404, "BOOK_NOT_FOUND", "No book with that id");

  const body = await readJSON(req);
  const changes = {};
  if (body.title !== undefined) changes.title = requireString(body.title, "title");
  if (body.author !== undefined) changes.author = requireString(body.author, "author");
  if (body.year !== undefined) {
    const year = Number(body.year);
    if (!Number.isInteger(year) || year < 1400 || year > 2100) {
      return sendError(req, res, 400, "INVALID_YEAR", "year must be an integer between 1400 and 2100");
    }
    changes.year = year;
  }
  if (Object.keys(changes).length === 0) {
    return sendError(req, res, 400, "EMPTY_PATCH", "Provide at least one of title, author, year");
  }

  Object.assign(book, changes);
  sendJSON(req, res, 200, { data: book });
});

route("DELETE", "/api/books/:id", (req, res, { params }) => {
  const index = books.findIndex((item) => item.id === Number(params.id));
  if (index === -1) return sendError(req, res, 404, "BOOK_NOT_FOUND", "No book with that id");
  const [removed] = books.splice(index, 1);
  sendJSON(req, res, 200, { data: removed });
});

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

const server = http.createServer(async (req, res) => {
  const startedAt = process.hrtime.bigint();
  req.requestId = req.headers["x-request-id"] || randomUUID();

  // WHY: `new URL` handles percent-decoding, query parsing, and path normalising.
  // Do not split `req.url` by hand in production.
  const url = new URL(req.url, `http://${req.headers.host || `${HOST}:${PORT}`}`);

  res.on("finish", () => {
    const ms = Number(process.hrtime.bigint() - startedAt) / 1e6;
    console.log(
      JSON.stringify({
        level: "info",
        requestId: req.requestId,
        method: req.method,
        path: url.pathname,
        status: res.statusCode,
        durationMs: Number(ms.toFixed(2)),
      })
    );
  });

  try {
    const { entry, params, allowed } = match(req.method, url.pathname);

    if (!entry) {
      if (allowed?.length) {
        res.setHeader("Allow", [...new Set([...allowed, "OPTIONS"])].join(", "));
        return sendError(req, res, 405, "METHOD_NOT_ALLOWED", `Allowed: ${allowed.join(", ")}`);
      }
      return sendError(req, res, 404, "NOT_FOUND", "Route not found");
    }

    await entry.handler(req, res, { url, params });
  } catch (error) {
    // PROD: send this to your error tracker with the request ID. Return a
    // generic message; the client cannot act on a stack trace.
    console.error(JSON.stringify({ level: "error", requestId: req.requestId, message: error.message }));
    if (res.headersSent) return res.destroy();
    const status = error.status || 500;
    sendError(req, res, status, status === 500 ? "INTERNAL_ERROR" : "BAD_REQUEST", status === 500 ? "Unexpected error" : error.message);
  }
});

// WHY: keep-alive reduces TCP/TLS handshakes, but idle sockets still consume
// file descriptors. Set timeouts deliberately.
server.keepAliveTimeout = 5_000;
server.headersTimeout = 6_000;

server.listen(PORT, HOST, () => {
  console.log(`HTTP routing lab on http://${HOST}:${PORT}`);
  console.log("GET /health, GET /api/books, POST /api/books, PATCH/DELETE /api/books/:id");
});
