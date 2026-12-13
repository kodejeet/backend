"use strict";

const { writeFileSync, existsSync } = require("node:fs");
const { join } = require("node:path");
const mine = join(__dirname, "mine.js");

if (process.argv.includes("--start")) {
  if (existsSync(mine)) {
    console.log("Keeping my existing practice/mine.js.");
  } else {
    writeFileSync(mine, `"use strict";

// See practice/README.md for contracts and examples.
function takeHead(bytes) {
  throw new Error("I need to find the end of one header block");
}

function mismatches(posts, stored) {
  throw new Error("I need to find authors whose stored totals are wrong");
}

function retry({ method, status, attempts, maxRetries, unusedOrigins }) {
  throw new Error("I need to decide whether another attempt is allowed");
}

module.exports = { takeHead, mismatches, retry };
`, { flag: "wx" });
    console.log("Created practice/mine.js. Try node --test-name-pattern=bytes practice/check.js");
  }
  return;
}

const { test } = require("node:test");
const assert = require("node:assert/strict");
const reference = process.argv.includes("--reference");
if (!reference && !existsSync(mine)) {
  console.error("Run node practice/check.js --start to create my working file.");
  process.exitCode = 1;
  return;
}
console.log(reference ? "Checking the reference answers" : "Checking my practice/mine.js");
const { takeHead, mismatches, retry } = require(reference ? "./reference" : mine);

const header = Buffer.from("GET /health HTTP/1.1\r\nHost: localhost");
const message = Buffer.concat([header, Buffer.from("\r\n\r\n")]);

test("bytes | no complete header yet, including a split delimiter", () => {
  for (let end = 0; end < message.length; end++) {
    assert.equal(takeHead(message.subarray(0, end)), null, `prefix of ${end} bytes`);
  }
});

test("bytes | complete header, next header, then an incomplete tail", () => {
  const tail = Buffer.from("GE");
  const bytes = Buffer.concat([message, message, tail]);
  const saved = Buffer.from(bytes);
  const first = takeHead(bytes);
  assert.deepEqual(first.head, header);
  assert.deepEqual(first.rest, Buffer.concat([message, tail]));
  assert.deepEqual(takeHead(first.rest), { head: header, rest: tail });
  assert.deepEqual(takeHead(message), { head: header, rest: Buffer.alloc(0) });
  assert.deepEqual(bytes, saved);
});

test("counts | a move fools the grand total", () => {
  const posts = [3, 2, 3, 3];
  const stored = new Map([[2, 2], [3, 2]]);
  assert.deepEqual(mismatches(posts, stored), [2, 3]);
  assert.deepEqual(posts, [3, 2, 3, 3]);
  assert.deepEqual([...stored], [[2, 2], [3, 2]]);
});

test("counts | missing authors on either side and an explicit zero", () => {
  assert.deepEqual(mismatches([2, 2, 5], new Map([[10, 1], [4, 0], [5, 1]])), [2, 10]);
  assert.deepEqual(mismatches([], new Map([[2, 0]])), []);
  assert.deepEqual(mismatches([7, 7], new Map([[7, 2]])), []);
});

const decision = changes => retry({
  method: "GET", status: 502, attempts: 1, maxRetries: 2, unusedOrigins: 2, ...changes,
});

test("retry | method and status both matter", () => {
  for (const method of ["GET", "HEAD", "OPTIONS"]) {
    for (const status of [502, 503, 504]) assert.equal(decision({ method, status }), true);
  }
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) assert.equal(decision({ method }), false);
  for (const status of [200, 404, 429, 500]) assert.equal(decision({ status }), false);
});

test("retry | the original attempt is free, a different origin is required", () => {
  assert.equal(decision({ attempts: 1, maxRetries: 0 }), false);
  assert.equal(decision({ attempts: 2, unusedOrigins: 1 }), true);
  assert.equal(decision({ attempts: 3 }), false);
  assert.equal(decision({ unusedOrigins: 0 }), false);
});
