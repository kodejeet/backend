# 03 — HTTPS, TLS, keys, and certificates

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
curl -vk https://localhost:8443/api/tls | jq
curl -v http://localhost:8080/
./03-https-tls/inspect.sh
```

`curl -k` ignores the fact that our certificate is self-signed. Without `-k`, curl rejects it — which is the correct behaviour: encryption without a trusted identity is not enough.

## What to observe

- `protocol`: `TLSv1.3` or `TLSv1.2`.
- `cipher.name`: for example `TLS_AES_256_GCM_SHA384` on 1.3, or `ECDHE-RSA-AES256-GCM-SHA384` on 1.2.
- `certificate.subjectaltname`: `DNS:localhost, IP Address:127.0.0.1`.
- `certificate.validTo`: the short expiry from `generate-cert.sh`.
- `clientCertificateAuthorized: false`: expected because the server did not request a client certificate. This is **not** the same as “the browser trusts our certificate”. Use `curl` without `-k` or `openssl s_client` to see the trust failure.
- The HTTP listener returns `301` with a `Location` header.

## Experiments

1. **Remove the SAN** from the certificate and regenerate. Modern clients reject it even if CN matches.
2. **Expire the certificate** (`-days 0`) and see the error.
3. **Trust the certificate locally** with `mkcert` and compare `authorized: true`.
4. **Capture the handshake** with `tcpdump -i lo -nn 'tcp port 8443'` and compare 1.2 vs 1.3 packet counts.
5. **Test an old client** with `openssl s_client -tls1` (should fail because `minVersion` is 1.2).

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
