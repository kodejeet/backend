# HTTPS, TLS, Keys and Certificates

**My prediction** — I trusted my local certificate and curl got a 200. The JSON still says `clientCertificateAuthorized: false`. Which side wrote that field?

<details><summary>Check my reasoning</summary>

The server wrote it about the client. I asked curl to check the server certificate. This server never asked curl for a client certificate. Those two observations fit together. I draw an arrow from the checker to the identity it checks before I use the word “trusted”.

</details>

In [lab 03](../code/03-https-tls/README.md) I trace `socket.authorized` into `tlsInfo`, then circle the argument I gave curl. If I remove just that argument, do I still get as far as the HTTP handler?

---

## 1. What HTTPS really is

**HTTPS = HTTP semantics carried inside a TLS session.**

TLS gives you three things:

| Goal | Mechanism |
|---|---|
| **Confidentiality** | Symmetric encryption (AES-GCM / ChaCha20-Poly1305) |
| **Integrity** | AEAD authentication tag (or MAC in older suites) |
| **Authentication** | X.509 certificates + digital signatures |

Plus one modern requirement:

| Goal | Mechanism |
|---|---|
| **Forward secrecy** | Ephemeral ECDHE keys — past sessions stay safe if the server key leaks |

```mermaid
flowchart LR
    A["HTTP request"] --> B["TLS record<br/>encrypt + authenticate"]
    B --> C["TCP or QUIC"]
    C --> D["IP"]
    D --> E["Wire"]
```

---

## 2. Symmetric vs asymmetric cryptography

| | Symmetric | Asymmetric |
|---|---|---|
| Keys | One shared key | Public + private pair |
| Speed | Fast (AES, ChaCha20) | Slow (RSA, ECDSA) |
| Use in TLS | Encrypts **application data** | Authenticates the server, agrees on the shared key |
| Key distribution | Hard — how do both sides get the key? | Public key can be shared; private key stays secret |

TLS uses **both**:

1. Asymmetric crypto to **authenticate** the server and **agree** on a secret.
2. Symmetric crypto to **encrypt the actual traffic**.

> Analogy: asymmetric crypto is the armored truck that safely exchanges a key; symmetric crypto is the fast car you drive afterwards.

---

## 3. The keys in a TLS session

```mermaid
flowchart TD
    A["Server long-term key pair<br/>RSA or ECDSA"] --> B["Signs the handshake<br/>proves server identity"]
    C["Client ephemeral ECDHE key"] --> E["ECDH shared secret"]
    D["Server ephemeral ECDHE key"] --> E
    E --> F["HKDF / PRF"]
    F --> G["Client write key + IV"]
    F --> H["Server write key + IV"]
    G --> I["Symmetric encryption of application data"]
    H --> I
```

- **Long-term key** — the private key behind the certificate. Used to sign the handshake (`CertificateVerify` in TLS 1.3, `ServerKeyExchange` in TLS 1.2 ECDHE).
- **Ephemeral key** — generated per connection for ECDHE. Discarded afterwards → **forward secrecy**.
- **Pre-master / shared secret** — the ECDH result. Never sent over the wire.
- **Master secret / traffic keys** — derived with a KDF (PRF in TLS 1.2, HKDF in TLS 1.3). Separate keys per direction.
- **PSK (pre-shared key)** — used for session resumption and 0-RTT.

> TLS 1.3 removed static RSA key exchange. If an attacker steals the server's private key, they still cannot decrypt past ECDHE sessions.

---

## 4. Certificates and the chain of trust

A certificate is a **signed statement** that binds a public key to a name (domain) and a set of usages.

### X.509 v3 fields worth knowing

| Field | Meaning |
|---|---|
| `subject` | Who the cert is for (CN is legacy; **SAN** is what matters) |
| `issuer` | Which CA signed it |
| `validity` | `notBefore` / `notAfter` |
| `subjectPublicKeyInfo` | The public key |
| `serialNumber` | Unique ID from the CA |
| `signatureAlgorithm` | How the CA signed it |
| **SAN** | Subject Alternative Names — the hostnames this cert is valid for |
| **KeyUsage / EKU** | What the key may do (e.g. `serverAuth`) |
| **BasicConstraints** | Is this a CA? Path length limit? |
| **AIA / CRL DP** | Where to fetch intermediate certs / revocation lists |
| **SCT** | Certificate Transparency log proof |

### Chain of trust

```mermaid
flowchart TD
    R["Root CA certificate<br/>(pre-installed in OS / browser trust store)"] -->|signs| I["Intermediate CA certificate<br/>(server sends this)"]
    I -->|signs| L["Leaf certificate<br/>example.com<br/>(server sends this)"]
    L -->|contains| K["Server public key"]
    K -.->|matches| P["Server private key<br/>(never leaves the server)"]
```

The server should send the **leaf + intermediates**. The client already has the **root**. A missing intermediate is the classic "works in Chrome, fails in curl/Java" bug.

### How a client validates a certificate

```mermaid
flowchart TD
    A["Server sends leaf + intermediates"] --> B["Build a chain to a trusted root"]
    B --> C{"Every signature valid?"}
    C -- No --> X["Reject"]
    C -- Yes --> D{"Now within validity window?"}
    D -- No --> X
    D -- Yes --> E{"Hostname matches SAN?"}
    E -- No --> X
    E -- Yes --> F{"KeyUsage / EKU allows serverAuth?"}
    F -- No --> X
    F -- Yes --> G{"Revoked? (OCSP / CRL / short-lived)"}
    G -- Yes --> X
    G -- No --> H["Accept and continue handshake"]
```

### Revocation

- **CRL** — CA publishes a list of revoked serials. Often large and stale.
- **OCSP** — client asks the CA about one cert. Privacy and latency cost.
- **OCSP stapling** — the server fetches and staples a signed response, so the client doesn't call the CA.
- **Short-lived certificates** — Let's Encrypt's 90-day certs make revocation less critical.
- **Must-Staple** — cert extension requiring a stapled OCSP response.

### Certificate Transparency

CAs submit issued certs to public CT logs. Browsers can detect a mis-issued cert for your domain. Check your domain at <https://crt.sh/>.

---

## 5. TLS 1.2 vs TLS 1.3 handshakes

### TLS 1.2 (ECDHE) — 2 round trips

```mermaid
sequenceDiagram
    participant C as Client
    participant S as Server
    C->>S: ClientHello<br/>random, cipher suites, SNI, ALPN
    S-->>C: ServerHello<br/>random, chosen cipher suite
    S-->>C: Certificate
    S-->>C: ServerKeyExchange<br/>ECDHE params + signature
    S-->>C: ServerHelloDone
    C->>S: ClientKeyExchange<br/>client ECDHE public key
    C->>S: ChangeCipherSpec
    C->>S: Finished (encrypted)
    S-->>C: ChangeCipherSpec
    S-->>C: Finished (encrypted)
    Note over C,S: Application data starts after 2 RTTs
```

### TLS 1.3 — 1 round trip

```mermaid
sequenceDiagram
    participant C as Client
    participant S as Server
    C->>S: ClientHello<br/>key_share, supported_versions, SNI, ALPN
    S-->>C: ServerHello<br/>key_share, chosen cipher
    S-->>C: EncryptedExtensions
    S-->>C: Certificate
    S-->>C: CertificateVerify (signature)
    S-->>C: Finished
    C->>S: Finished
    Note over C,S: Application data starts after 1 RTT
```

### TLS 1.3 0-RTT (session resumption)

```mermaid
sequenceDiagram
    participant C as Client
    participant S as Server
    Note over C,S: Earlier session produced a PSK ticket
    C->>S: ClientHello + PSK + early_data
    C->>S: 0-RTT application data (replayable)
    S-->>C: ServerHello + Finished
    Note over C,S: Server may reject early data and fall back to 1-RTT
```

**0-RTT is not free:** early data can be replayed by an attacker. Only use it for idempotent requests (GET, safe APIs), never for payments or state changes.

### Cipher suites

| Version | Example | Meaning |
|---|---|---|
| TLS 1.2 | `TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256` | ECDHE key exchange, RSA auth, AES-128-GCM, SHA-256 PRF |
| TLS 1.3 | `TLS_AES_128_GCM_SHA256` | AEAD + hash only; key exchange is negotiated separately |

TLS 1.3 suites only specify the **record protection**. Authentication and key exchange are separate (`ecdsa_secp256r1_sha256`, `rsa_pss_rsae_sha256`, etc.).

---

## 6. SNI, ALPN, HSTS, and resumption

| Mechanism | What it does | Where |
|---|---|---|
| **SNI** | Client says which hostname it wants, so one IP can serve many certs | ClientHello extension |
| **ALPN** | Negotiates the application protocol (`h2`, `http/1.1`) | ClientHello / ServerHello |
| **HSTS** | Forces browsers to use HTTPS for a domain | `Strict-Transport-Security` response header |
| **Session ID / ticket** | Resumes a previous TLS session without a full handshake | TLS 1.2 |
| **PSK ticket** | Resumption and 0-RTT in TLS 1.3 | NewSessionTicket |
| **ECH** | Encrypts SNI (privacy) | Emerging; not universal |

> SNI is sent in plaintext in classic TLS. That leaks which site you visit even over HTTPS. ECH (Encrypted Client Hello) aims to fix that.

---

## 7. HTTPS in practice

### Inspect a live handshake

```bash
# Full certificate chain + handshake details
openssl s_client -connect example.com:443 -servername example.com -showcerts

# Force TLS 1.3
openssl s_client -connect example.com:443 -tls1_3

# Check ALPN negotiation (h2)
openssl s_client -connect example.com:443 -alpn h2

# Decode a certificate
openssl x509 -in cert.pem -noout -text

# Verify a chain
openssl verify -CAfile chain.pem cert.pem

# See the HTTP response and TLS details
curl -vI https://example.com
```

### Create a self-signed cert for local development

```bash
openssl req -x509 -newkey rsa:2048 -nodes \
  -keyout key.pem -out cert.pem -days 365 \
  -subj "/CN=localhost" \
  -addext "subjectAltName=DNS:localhost,IP:127.0.0.1"
```

Better: use [`mkcert`](https://github.com/FiloSottile/mkcert), which installs a local CA your browser trusts.

### Production certificates

- **Let's Encrypt / ACME** — free, automated, 90-day certs. `certbot` or your cloud provider's ACME client.
- **Mozilla SSL Configuration Generator** — battle-tested nginx/Apache/HAProxy TLS configs: <https://ssl-config.mozilla.org/>
- **Test your endpoint** — <https://www.ssllabs.com/ssltest/> and <https://badssl.com/> for broken-cert scenarios.
- **Renewal** — automate it and monitor expiry. Most "HTTPS outages" are expired certs.

### Minimal nginx TLS config

```nginx
server {
    listen 443 ssl http2;
    server_name example.com;

    ssl_certificate     /etc/letsencrypt/live/example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/example.com/privkey.pem;

    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_prefer_server_ciphers off;

    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
}
```

Use `fullchain.pem`, not `cert.pem` — that is the #1 cause of incomplete-chain errors.

---

## 8. Common failure modes

| Symptom | Likely cause | Fix |
|---|---|---|
| `certificate has expired` | Renewal failed | Renew; monitor expiry |
| `hostname mismatch` | Cert SAN doesn't include the name | Reissue with correct SAN |
| `unable to get local issuer certificate` | Missing intermediate | Serve `fullchain.pem` |
| `self signed certificate` | Internal/self-signed cert | Install your CA in the trust store, or use mkcert |
| `wrong version number` | TLS sent to a plaintext port (or vice versa) | Check the port/protocol |
| Handshake fails only for old clients | TLS 1.3-only or removed ciphers | Support TLS 1.2 if required |
| `sslv3 alert handshake failure` | No shared cipher / SNI missing | Check SNI and cipher config |
| Works in browser, fails in Java/curl | Incomplete chain or missing SAN | Serve intermediates; check SAN |
| `certificate is not yet valid` | Clock skew | Fix system time (NTP) |
| OCSP timeout | CA/OCSP responder unreachable | Enable stapling or use short-lived certs |

---

## 9. Cheat sheet

```text
Symmetric:   AES-128-GCM, AES-256-GCM, ChaCha20-Poly1305
Asymmetric:  RSA-2048/3072/4096, ECDSA P-256, Ed25519
Key exchange: ECDHE (X25519, P-256)
Hashes:      SHA-256, SHA-384
TLS 1.2:     2-RTT full handshake, static RSA or ECDHE
TLS 1.3:     1-RTT full handshake, ECDHE only, 0-RTT with PSK
Certificate: leaf + intermediate(s); root is in the trust store
Validation:  chain → validity → hostname/SAN → usage → revocation
```

---

## 10. Further reading

**Specs**
- TLS 1.3 — RFC 8446: <https://www.rfc-editor.org/rfc/rfc8446>
- TLS 1.2 — RFC 5246: <https://www.rfc-editor.org/rfc/rfc5246>
- X.509 — RFC 5280: <https://www.rfc-editor.org/rfc/rfc5280>
- Hostname verification — RFC 6125: <https://www.rfc-editor.org/rfc/rfc6125>
- HSTS — RFC 6797: <https://www.rfc-editor.org/rfc/rfc6797>
- ACME — RFC 8555: <https://www.rfc-editor.org/rfc/rfc8555>

**Explainers and books**
- High Performance Browser Networking — TLS chapter: <https://hpbn.co/transport-layer-security-tls/>
- Cloudflare: What is TLS? — <https://www.cloudflare.com/learning/ssl/transport-layer-security-tls/>
- OpenSSL Cookbook (free): <https://www.feistyduck.com/library/openssl-cookbook/>
- Bulletproof SSL and TLS: <https://www.feistyduck.com/books/bulletproof-ssl-and-tls/>
- Julia Evans: networking zines — <https://wizardzines.com/zines/bite-size-networking/>

**Tools**
- Mozilla SSL Configuration Generator — <https://ssl-config.mozilla.org/>
- SSL Labs test — <https://www.ssllabs.com/ssltest/>
- badssl.com (deliberately broken certs) — <https://badssl.com/>
- Certificate Transparency search — <https://crt.sh/>
- mkcert — <https://github.com/FiloSottile/mkcert>
- Let's Encrypt — <https://letsencrypt.org/>
