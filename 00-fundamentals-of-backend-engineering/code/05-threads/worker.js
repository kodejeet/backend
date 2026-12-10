#!/usr/bin/env node
/**
 * Lab 05b — Move CPU-bound work to a worker thread.
 *
 * Run: node 05-threads/worker.js
 *
 * Worker threads share the process (and memory, if you use SharedArrayBuffer)
 * but have their own event loop and V8 isolate. The main thread stays free to
 * accept requests and run timers while the worker computes.
 */
"use strict";

const { Worker, isMainThread, parentPort, workerData } = require("node:worker_threads");
const { performance } = require("node:perf_hooks");
const os = require("node:os");

function fib(n) {
  if (n < 2) return n;
  return fib(n - 1) + fib(n - 2);
}

if (!isMainThread) {
  const result = fib(workerData.n);
  parentPort.postMessage(result);
  return;
}

const N = Number(process.env.FIB_N || 40);
const startedAt = performance.now();
let ticks = 0;

const interval = setInterval(() => {
  ticks += 1;
  console.log(`tick ${ticks} at ${(performance.now() - startedAt).toFixed(0)}ms`);
}, 100);

console.log(`Main thread: ${os.cpus().length} CPUs, pid ${process.pid}`);
console.log(`Offloading fib(${N}) to a worker...`);

const worker = new Worker(__filename, { workerData: { n: N } });

worker.on("message", (result) => {
  const elapsed = performance.now() - startedAt;
  clearInterval(interval);
  console.log(`fib(${N}) = ${result}`);
  console.log(`Worker finished in ${elapsed.toFixed(0)}ms`);
  console.log(`Timer ticks: ${ticks} (the main event loop stayed responsive)`);
});

worker.on("error", (error) => {
  clearInterval(interval);
  console.error("Worker failed:", error);
  process.exitCode = 1;
});

worker.on("exit", (code) => {
  if (code !== 0) console.error(`Worker exited with code ${code}`);
});
