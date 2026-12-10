#!/usr/bin/env node
/**
 * Lab 03 — HTTPS and TLS without a framework.
 *
 * Run:
 *   ./03-https-tls/generate-cert.sh
 *   node 03-https-tls/server.js
 *
 * Test:
 *   curl -vk https://localhost:8443/api/tls | jq
 *   curl -v http://localhost:8080/            # 301 redirect to HTTPS
 *   openssl s_client -connect localhost:8443 -servername localhost -tls1_3 </dev/null
 *
 * This server uses a self-signed certificate, so curl will warn. That is the
 * point: TLS gives you encryption, but a certificate is what gives you identity.
 */
"use strict";

const https = require("node:https");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const HTTPS_PORT = Number(process.env.HTTPS_PORT || 8443);
const HTTP_PORT = Number(process.env.HTTP_PORT || 8080);
const HOST = process.env.HOST || "127.0.0.1";
const CERT_DIR = process.env.CERT_DIR || path.join(__dirname, "certs");
const KEY_PATH = path.join(CERT_DIR, "key.pem");
const CERT_PATH = path.join(CERT_DIR, "cert.pem");

if (!fs.existsSync(KEY_PATH) || !fs.existsSync(CERT_PATH)) {
  console.error(`Missing certificate files in ${CERT_DIR}`);
  console.error("Run ./03-https-tls/generate-cert.sh first.");
  process.exit(1);
}

const tlsOptions = {
  key: fs.readFileSync(KEY_PATH),
  cert: fs.readFileSync(CERT_PATH),
  // PROD: keep TLS 1.2 for compatibility, but prefer 1.3. Disable old versions.
  minVersion: "TLSv1.2",
  maxVersion: "TLSv1.3",
  // PROD: restrict to modern AEAD suites; Node/OpenSSL defaults are reasonable.
};

function certificateInfo(certificate) {
  if (!certificate || !certificate.subject) return null;
  return {
    subject: certificate.subject,
    issuer: certificate.issuer,
    validFrom: certificate.valid_from,
    validTo: certificate.valid_to,
    fingerprint256: certificate.fingerprint256,
    san: certificate.subjectaltname,
  };
}

function tlsInfo(socket) {
  const cipher = socket.getCipher();
  const localCertificate = typeof socket.getCertificate === "function" ? socket.getCertificate() : null;
  const peerCertificate = socket.getPeerCertificate ? socket.getPeerCertificate() : null;

  return {
    protocol: socket.getProtocol(),
    cipher: cipher && { name: cipher.name, version: cipher.version },
    alpn: socket.alpnProtocol || null,
    // WHY: on a server, `authorized` refers to the *client* certificate, not
    // the server's own certificate. A browser normally sends no client cert,
    // so false here is expected and says nothing about the self-signed cert.
    clientCertificateAuthorized: socket.authorized,
    clientCertificateError: socket.authorizationError || null,
    certificate: certificateInfo(localCertificate),
    peerCertificate: certificateInfo(peerCertificate),
  };
}

const server = https.createServer(tlsOptions, (req, res) => {
  const url = new URL(req.url, `https://${req.headers.host || `localhost:${HTTPS_PORT}`}`);

  // WHY: HSTS tells browsers to use HTTPS for future requests. Start with a
  // short max-age in development; production uses a long max-age and preload.
  res.setHeader("Strict-Transport-Security", "max-age=300; includeSubDomains");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "no-store");

  if (url.pathname === "/api/tls") {
    const body = JSON.stringify({ ok: true, tls: tlsInfo(req.socket) }, null, 2);
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(body),
    });
    return res.end(body);
  }

  if (url.pathname === "/api/echo" && req.method === "POST") {
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      const body = JSON.stringify({ received: raw, encryptedInTransit: true }, null, 2);
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
      res.end(body);
    });
    return;
  }

  const info = tlsInfo(req.socket);
  const body = `<!doctype html>
<meta charset="utf-8">
<title>HTTPS lab</title>
<h1>HTTPS is HTTP inside a TLS session</h1>
<p>You are talking to a Node <code>https</code> server.</p>
<ul>
  <li>TLS protocol: <strong>${info.protocol}</strong></li>
  <li>Cipher: <strong>${info.cipher?.name || "?"}</strong></li>
  <li>Certificate CN/SAN: <strong>${info.certificate?.san || info.certificate?.subject?.CN || "?"}</strong></li>
  <li>Certificate valid to: <strong>${info.certificate?.validTo || "?"}</strong></li>
  <li>Client certificate authorized: <strong>${info.clientCertificateAuthorized}</strong> (no client cert was requested)</li>
</ul>
<p>Try <a href="/api/tls">/api/tls</a> for the full handshake details.</p>
<p>Inspect with <code>openssl s_client -connect localhost:8443 -servername localhost</code>.</p>`;

  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
});

server.on("tlsClientError", (error) => {
  // OBSERVE: a client that rejects the self-signed cert still completes a TCP
  // connection; the failure happens during/after the TLS handshake.
  console.error("TLS client error:", error.message);
});

server.listen(HTTPS_PORT, HOST, () => {
  console.log(`HTTPS lab on https://${HOST}:${HTTPS_PORT}`);
  console.log(`TLS info: https://localhost:${HTTPS_PORT}/api/tls`);
});

// WHY: a separate HTTP listener makes the upgrade explicit. In production,
// terminate TLS at a proxy/load balancer and redirect port 80 to 443.
const redirectServer = http.createServer((req, res) => {
  const location = `https://${req.headers.host?.split(":")[0] || "localhost"}:${HTTPS_PORT}${req.url}`;
  res.writeHead(301, { Location: location, "Content-Length": 0 });
  res.end();
});

redirectServer.listen(HTTP_PORT, HOST, () => {
  console.log(`HTTP -> HTTPS redirect on http://${HOST}:${HTTP_PORT}`);
});

// OBSERVE: compare handshakes:
//   openssl s_client -connect localhost:8443 -servername localhost -tls1_3 </dev/null
//   openssl s_client -connect localhost:8443 -servername localhost -tls1_2 </dev/null
// TLS 1.3 completes in one round trip; TLS 1.2 needs two.
