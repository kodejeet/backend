#!/usr/bin/env node
/**
 * Lab 05a — CPU-bound work on the main thread blocks the event loop.
 *
 * Run: node 05-threads/blocking.js
 *
 * While `fib(40)` runs, the interval callback cannot run. Timers, I/O
 * callbacks, and incoming requests all wait. This is why "Node is single
 * threaded" matters for CPU-bound work.
 */
"use strict";

const { performance } = require("node:perf_hooks");

function fib(n) {
  if (n < 2) return n;
  return fib(n - 1) + fib(n - 2);
}

const N = Number(process.env.FIB_N || 40);
const INTERVAL_MS = 100;
let ticks = 0;

const interval = setInterval(() => {
  ticks += 1;
  console.log(`tick ${ticks} at ${(performance.now() - startedAt).toFixed(0)}ms`);
}, INTERVAL_MS);

const startedAt = performance.now();
console.log(`Computing fib(${N}) on the main thread...`);

const result = fib(N);
const elapsed = performance.now() - startedAt;

clearInterval(interval);

const expectedTicks = Math.floor(elapsed / INTERVAL_MS);
console.log(`fib(${N}) = ${result}`);
console.log(`Blocked for ${elapsed.toFixed(0)}ms`);
console.log(`Timer ticks: ${ticks} (expected ~${expectedTicks} if the loop were free)`);
console.log("OBSERVE: ticks are far fewer than expected because the event loop was blocked.");
