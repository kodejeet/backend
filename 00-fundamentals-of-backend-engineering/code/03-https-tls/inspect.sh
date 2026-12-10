#!/usr/bin/env bash
# Inspect the local HTTPS lab from the command line.
set -euo pipefail

HOST="${HOST:-localhost}"
PORT="${PORT:-8443}"

echo "=== TLS 1.3 handshake ==="
openssl s_client -connect "$HOST:$PORT" -servername "$HOST" -tls1_3 </dev/null 2>/dev/null |
  grep -E 'Protocol|Cipher|Verify return code|subject=|issuer=' || true

echo
echo "=== TLS 1.2 handshake ==="
openssl s_client -connect "$HOST:$PORT" -servername "$HOST" -tls1_2 </dev/null 2>/dev/null |
  grep -E 'Protocol|Cipher|Verify return code|subject=|issuer=' || true

echo
echo "=== Certificate chain ==="
openssl s_client -connect "$HOST:$PORT" -servername "$HOST" -showcerts </dev/null 2>/dev/null |
  openssl x509 -noout -subject -issuer -dates -ext subjectAltName 2>/dev/null || true

echo
echo "=== curl (ignores the self-signed trust error) ==="
curl -sk "https://$HOST:$PORT/api/tls" | head -40
