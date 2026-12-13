"use strict";

// Only the headers of the bodyless requests in lab 01.
function takeHead(bytes) {
  const end = bytes.indexOf("\r\n\r\n");
  if (end === -1) return null;
  return { head: bytes.subarray(0, end), rest: bytes.subarray(end + 4) };
}

// Recount from scratch so I don't repeat the trigger's logic.
function mismatches(posts, stored) {
  const actual = new Map();
  for (const author of posts) actual.set(author, (actual.get(author) ?? 0) + 1);
  const ids = new Set([...stored.keys(), ...actual.keys()]);
  return [...ids]
    .filter(id => (stored.get(id) ?? 0) !== (actual.get(id) ?? 0))
    .sort((a, b) => a - b);
}

// This exercise handles complete replies before forwarding any bytes.
function retry({ method, status, attempts, maxRetries, unusedOrigins }) {
  const retriesAlreadyUsed = attempts - 1;
  return ["GET", "HEAD", "OPTIONS"].includes(method)
    && [502, 503, 504].includes(status)
    && retriesAlreadyUsed < maxRetries
    && unusedOrigins > 0;
}

module.exports = { takeHead, mismatches, retry };
