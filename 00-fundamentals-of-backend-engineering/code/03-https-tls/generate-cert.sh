#!/usr/bin/env bash
# Generate a short-lived self-signed certificate for localhost.
# Never use this in production; browsers and clients will not trust it.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/certs"
mkdir -p "$DIR"

openssl req -x509 -newkey rsa:2048 -sha256 -days 2 -nodes \
  -keyout "$DIR/key.pem" \
  -out "$DIR/cert.pem" \
  -subj "/C=US/ST=California/L=Local/O=Backend Labs/OU=Study/CN=localhost" \
  -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" \
  -addext "keyUsage=digitalSignature,keyEncipherment" \
  -addext "extendedKeyUsage=serverAuth"

chmod 600 "$DIR/key.pem"
echo "Wrote:"
echo "  $DIR/cert.pem"
echo "  $DIR/key.pem"
echo
openssl x509 -in "$DIR/cert.pem" -noout -subject -issuer -dates -ext subjectAltName
