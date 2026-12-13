# 03 — HTTPS, TLS, keys, and certificates

**My prediction** — I request `http://127.0.0.1:8080/api/tls` and get 301. Has my client completed a TLS handshake with this lab yet?

<details><summary>Check my reasoning</summary>

The first request was plain HTTP. The response supplies a Location on port 8443. I need a second connection to that listener for the TLS handshake and the JSON. If I follow redirects automatically, those two steps can look like one.

</details>

I compare a plain `curl -i` with `curl -iL --cacert 03-https-tls/certs/cert.pem http://127.0.0.1:8080/api/tls` from `code/`. I count status lines and mark which listener wrote each one.

## Concept

**HTTPS = HTTP semantics carried inside a TLS session.** TLS provides:

| Property | Mechanism |
|---|---|
| Confidentiality | Symmetric encryption (AES-GCM or ChaCha20-Poly1305) |
| Integrity | AEAD authentication tag |
| Authentication | X.509 certificate + digital signature |

The handshake is the interesting part:

- **TLS 1.2:** client hello → server hello + certificate → key exchange → finished. Two round trips.
- **TLS 1.3:** client hello includes a key share; server responds with its key share and certificate. One round trip, and the certificate is encrypted.

A certificate binds a **public key** to a **name** (CN/SAN) and is signed by a **certificate authority**. The client trusts a set of root CAs; the server sends a chain proving its certificate leads to one of them.

## Run it

```bash
cd 00-fundamentals-of-backend-engineering/code
chmod +x 03-https-tls/generate-cert.sh 03-https-tls/inspect.sh
./03-https-tls/generate-cert.sh
npm run https
```

In another terminal:

```bash
curl --cacert 03-https-tls/certs/cert.pem https://127.0.0.1:8443/api/tls | jq
curl -v http://localhost:8080/
./03-https-tls/inspect.sh
```

I pass the generated lab certificate to [curl for this request](https://curl.se/docs/sslcerts.html). With a fresh certificate and my default trust store I expect verification to fail if I leave out `--cacert 03-https-tls/certs/cert.pem`. The generator replaces the two lab PEM files on each run.

## What to observe

- `protocol`: `TLSv1.3` or `TLSv1.2`.
- `cipher.name`: for example `TLS_AES_256_GCM_SHA384` on 1.3, or `ECDHE-RSA-AES256-GCM-SHA384` on 1.2.
- `certificate.subjectaltname`: `DNS:localhost, IP Address:127.0.0.1`.
- `certificate.validTo`: the short expiry from `generate-cert.sh`.
- `clientCertificateAuthorized: false`: expected because the server did not request a client certificate. This is **not** the same as “the browser trusts our certificate”. I check the curl exit status on the client.
- The HTTP listener returns `301` with a `Location` header.

## Experiments

I run both commands from `code/` while HTTPS is running.

```bash
curl --cacert 03-https-tls/certs/cert.pem --tlsv1.2 --tls-max 1.2 https://127.0.0.1:8443/api/tls
curl --cacert 03-https-tls/certs/cert.pem --tlsv1.3 --tls-max 1.3 https://127.0.0.1:8443/api/tls
```

I compare `tls.protocol` and `tls.cipher.name`. Which fields stayed fixed? I can change the negotiated protocol and still see the same certificate fingerprint. My curl build needs support for the requested TLS version.

## Production notes

- Terminate TLS at a proxy/load balancer (nginx, Envoy, ALB) so app servers speak plain HTTP inside a trusted network.
- Use ACME/Let's Encrypt for public certificates; automate renewal.
- Keep the private key secret, `chmod 600`, and never commit it.
- Enable HSTS only after you are sure every subdomain supports HTTPS.
- Monitor certificate expiry.
- Prefer TLS 1.3; keep 1.2 for compatibility.

## Questions

1. What does a certificate actually prove?
2. Why does TLS 1.3 need fewer round trips than 1.2?
3. What is the difference between encryption and authentication?
4. Why can't a self-signed certificate protect users on the public internet?

## Going further

- Matching note: [HTTPS, TLS, keys and certificates](../../notes/02-https-tls-keys-certificates.md)
- [Cloudflare — What is TLS?](https://www.cloudflare.com/learning/ssl/what-is-tls/)
- [RFC 8446 — TLS 1.3](https://www.rfc-editor.org/rfc/rfc8446)
- [Bulletproof SSL and TLS (free sample chapters)](https://www.feistyduck.com/books/bulletproof-ssl-and-tls/)
- [mkcert](https://github.com/FiloSottile/mkcert)
