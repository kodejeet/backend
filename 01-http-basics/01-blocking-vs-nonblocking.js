// Blocking vs non-blocking I/O on Node's event loop.
//
// Run: node 01-blocking-vs-nonblocking.js
//
// `readFileSync` stops the event loop until the file is fully read. While it
// runs, timers, socket callbacks, and other requests cannot make progress.
// `readFile` hands the work to libuv and returns immediately; the callback runs
// later, when the data is ready.
//
// The file is small, so the blocking delay is tiny. The point is the ordering:
// watch which lines print before the callback.

const fs = require("node:fs");
const os = require("node:os");

const FILE = __filename; // read this source file as the sample payload

console.log(`CPUs: ${os.cpus().length}`);
console.log(`libuv thread pool: ${process.env.UV_THREADPOOL_SIZE || 4}`);

// 1. Blocking: the next line cannot run until the read finishes.
const blockingStart = process.hrtime.bigint();
const blockingData = fs.readFileSync(FILE, "utf8");
const blockingMs = Number(process.hrtime.bigint() - blockingStart) / 1e6;
console.log(`sync read: ${blockingData.length} bytes in ${blockingMs.toFixed(3)}ms`);

// 2. Non-blocking: the callback is queued; the rest of this file runs first.
const asyncStart = process.hrtime.bigint();
fs.readFile(FILE, "utf8", (error, asyncData) => {
  if (error) {
    console.error("async read failed:", error.message);
    return;
  }
  const asyncMs = Number(process.hrtime.bigint() - asyncStart) / 1e6;
  console.log(`async read: ${asyncData.length} bytes in ${asyncMs.toFixed(3)}ms (callback)`);

  // This runs after the synchronous code below, even if the disk was fast.
  setTimeout(() => {
    console.log("timer: event loop is still alive");
  }, 0);
});

console.log("synchronous code after fs.readFile()");
console.log("OBSERVE: the async callback prints after this line, not before it.");
