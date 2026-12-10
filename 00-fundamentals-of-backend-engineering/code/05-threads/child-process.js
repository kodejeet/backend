#!/usr/bin/env node
/**
 * Lab 05c — Child process instead of a worker thread.
 *
 * Run: node 05-threads/child-process.js
 *
 * A child process has its own address space, V8 isolate, and event loop. It is
 * heavier than a worker but gives stronger isolation: a crash or memory leak
 * does not take down the parent.
 */
"use strict";

const { fork } = require("node:child_process");
const { performance } = require("node:perf_hooks");

function fib(n) {
  if (n < 2) return n;
  return fib(n - 1) + fib(n - 2);
}

// Child mode: compute and send the result back over IPC.
if (process.argv[2] === "child") {
  const n = Number(process.argv[3] || 40);
  process.send({ type: "result", value: fib(n) });
  process.exit(0);
}

// Parent mode.
const N = Number(process.env.FIB_N || 40);
const startedAt = performance.now();

const child = fork(__filename, ["child", String(N)], {
  // PROD: limit memory/CPU with cgroups or a job queue, not just Node options.
  execArgv: [],
});

child.on("message", (message) => {
  if (message?.type !== "result") return;
  const elapsed = performance.now() - startedAt;
  console.log(`child fib(${N}) = ${message.value}`);
  console.log(`child pid finished in ${elapsed.toFixed(0)}ms`);
});

child.on("exit", (code, signal) => {
  console.log(`child exited code=${code} signal=${signal}`);
});

// The parent event loop is free while the child computes.
setInterval(() => console.log("parent tick"), 150).unref();
