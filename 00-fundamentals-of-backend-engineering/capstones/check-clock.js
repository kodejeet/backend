"use strict";

// One response takes longer than my whole issue window.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { createServer } = require("node:http");
const { join } = require("node:path");
const run = require("node:util").promisify(require("node:child_process").execFile);

for (const project of ["01-http-server", "02-reverse-proxy"]) {
  test(project + " accounts for time spent finishing the last response", async t => {
    const origin = createServer((req, res) => {
      setTimeout(() => {
        res.writeHead(200, { "Content-Length": 2 });
        res.end("OK");
      }, 300);
    });
    origin.listen(0, "127.0.0.1");
    await once(origin, "listening");
    t.after(() => origin.close());
    const { stdout } = await run(process.execPath, [
      join(__dirname, project, "bench/loadgen.js"),
      "--port", String(origin.address().port), "--connections", "1",
      "--warmup", "0", "--duration", "0.1", "--json",
    ], { timeout: 5000 });
    const result = JSON.parse(stdout);
    assert.equal(result.requests, 1);
    assert.equal(result.errors, 0);
    assert.ok(result.elapsedSeconds > result.durationSeconds);
    assert.equal(result.rps, result.requests / result.elapsedSeconds);
    t.diagnostic(`1 / ${result.elapsedSeconds.toFixed(3)}s = ${result.rps.toFixed(2)} req/s`);
  });
}
