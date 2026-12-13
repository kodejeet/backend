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

// The interval is cancelled before it ever gets a turn. This separate
// timer stays scheduled so I can actually measure the delay.
setTimeout(() => {
  const waited = performance.now() - startedAt;
  console.log(`A ${INTERVAL_MS}ms timer ran after ${waited.toFixed(0)}ms`);
}, INTERVAL_MS);
const result = fib(N);
const elapsed = performance.now() - startedAt;

clearInterval(interval);

const expectedTicks = Math.floor(elapsed / INTERVAL_MS);
console.log(`fib(${N}) = ${result}`);
console.log(`Blocked for ${elapsed.toFixed(0)}ms`);
console.log(`Timer ticks: ${ticks} (expected ~${expectedTicks} if the loop were free)`);
console.log("OBSERVE: compare timer delay with the time spent in fib.");
