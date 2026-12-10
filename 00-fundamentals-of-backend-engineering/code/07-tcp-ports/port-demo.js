#!/usr/bin/env node
/**
 * Lab 07 — Ephemeral ports, 5-tuples, and TIME_WAIT.
 *
 * Run: node 07-tcp-ports/port-demo.js
 *
 * Every outbound TCP connection needs a unique 4-tuple:
 *   (source IP, source port, destination IP, destination port)
 * plus the protocol. The kernel picks the source port from the ephemeral range.
 * When the client closes first, its side enters TIME_WAIT for 2*MSL so late
 * packets cannot be mistaken for a new connection.
 */
"use strict";

const net = require("node:net");
const fs = require("node:fs");
const { once } = require("node:events");
const { execFileSync } = require("node:child_process");

const CONNECTIONS = Number(process.env.CONNECTIONS || 12);

function readEphemeralRange() {
  try {
    return fs.readFileSync("/proc/sys/net/ipv4/ip_local_port_range", "utf8").trim();
  } catch {
    return "(not available on this OS; on Linux check /proc/sys/net/ipv4/ip_local_port_range)";
  }
}

function showSockets(port, label) {
  console.log(`\n=== ${label} ===`);
  try {
    const output = execFileSync("ss", ["-tanp"], { encoding: "utf8" });
    const lines = output.split("\n").filter((line) => line.includes(`:${port}`));
    console.log(lines.length ? lines.join("\n") : `(no sockets for port ${port})`);
  } catch (error) {
    console.log("`ss` is not available:", error.message);
  }
}

async function main() {
  console.log("Ephemeral port range:", readEphemeralRange());

  const server = net.createServer((socket) => {
    socket.on("data", () => {});
    socket.on("error", () => {});
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  console.log(`Echo server listening on 127.0.0.1:${port}`);

  const clients = [];
  for (let i = 0; i < CONNECTIONS; i += 1) {
    const client = net.connect({ host: "127.0.0.1", port });
    await once(client, "connect");
    clients.push(client);
  }

  console.log("\nClient sockets (source port -> destination port):");
  for (const client of clients) {
    console.log(`  ${client.localAddress}:${client.localPort} -> ${client.remoteAddress}:${client.remotePort}`);
  }

  showSockets(port, "established sockets on the server port");

  console.log("\nClosing clients (client closes first)...");
  for (const client of clients) client.end();
  await new Promise((resolve) => setTimeout(resolve, 500));

  // OBSERVE: the client side should now be in TIME_WAIT. The server side may be
  // in CLOSE_WAIT briefly, then closed. TIME_WAIT is a feature, not a bug.
  showSockets(port, "after close (look for TIME_WAIT)");

  server.close();
  console.log("\nDone. Try again with CONNECTIONS=1000; watch the ephemeral port usage.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
