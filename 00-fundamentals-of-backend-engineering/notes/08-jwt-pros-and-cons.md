# JSON Web Token (JWT), its Pros and Cons

**My prediction** — I change someone's role in my user table. I still have a valid token with the old role. Where in lab 04 would the new role enter the decision?

<details><summary>Check my reasoning</summary>

I trace the protected route back to the verified payload. The route uses the role stored there and does no fresh user lookup. A short lifetime bounds how long that snapshot can last. If role changes need to take effect immediately, I need a fresh permission check or another way to invalidate the old decision.

</details>

I trace [lab 04](../code/04-jwt-auth/server.js) from `signJWT` to `/api/admin`. Then I compare where [lab 09](../code/09-owasp/server.js) looks up a session. I check whether that session also stores a copy of the role.

---

## 1. What a JWT is

A JWT is a compact, URL-safe way to represent **claims** between two parties. It is defined by RFC 7519 and built on JSON + base64url + a signature.

```text
eyJhbGciOiJSUzI1NiIsImtpZCI6IjIwMjQtMDEifQ.eyJzdWIiOiI0MiIsInJvbGUiOiJhZG1pbiIsImV4cCI6MTcwMDAwMDAwMH0.signature
└──────────────── header ────────────────┘ └──────────────── payload ────────────────┘ └─ signature ─┘
```

### Header

```json
{
  "alg": "RS256",
  "typ": "JWT",
  "kid": "2024-01"
}
```

- `alg` — signing algorithm (`HS256`, `RS256`, `ES256`, `EdDSA`).
- `typ` — usually `JWT`.
- `kid` — key ID, used to select the right key during rotation.

### Payload (claims)

```json
{
  "iss": "https://auth.example.com",
  "sub": "user-42",
  "aud": "api.example.com",
  "exp": 1700000000,
  "nbf": 1699999000,
  "iat": 1699999000,
  "jti": "6f1c2a9e",
  "role": "admin"
}
```

| Claim | Meaning |
|---|---|
| `iss` | Issuer |
| `sub` | Subject (usually user ID) |
| `aud` | Audience (which API this token is for) |
| `exp` | Expiry time (Unix seconds) |
| `nbf` | Not valid before |
| `iat` | Issued at |
| `jti` | Unique token ID (for revocation/denylists) |

> The payload is **base64url, not encrypted**. Anyone holding the token can read it. Never put secrets, passwords, or sensitive PII in a JWT.

### Signature

The signature protects the header and payload from tampering:

```text
RS256: sign(header + "." + payload, private_key)
HS256: HMAC-SHA256(header + "." + payload, shared_secret)
```

The receiver verifies with the public key (asymmetric) or the shared secret (symmetric).

---

## 2. JWS vs JWE

| | JWS | JWE |
|---|---|---|
| What it does | **Signs** (integrity + authenticity) | **Encrypts** (confidentiality) |
| Payload readable? | Yes | No |
| Typical use | Access tokens, ID tokens | Sensitive claims, nested tokens |
| Spec | RFC 7515 | RFC 7516 |

Most "JWTs" you meet are **JWS**. If you need confidentiality, use JWE or keep sensitive data server-side.

---

## 3. Stateless authentication flow

```mermaid
sequenceDiagram
    participant U as User
    participant A as Auth service
    participant API as API / resource server
    U->>A: POST /login (credentials)
    A->>A: Verify password / MFA
    A-->>U: Access token (15 min) + refresh token (rotating)
    U->>API: Authorization: Bearer <access token>
    API->>API: Verify signature, exp, iss, aud
    API-->>U: 200 OK
    U->>A: POST /refresh (refresh token)
    A-->>U: New access token (+ rotated refresh token)
```

The API does **not** need a session lookup. It verifies the signature and claims locally. That is the entire appeal.

---

## 4. Pros

| Pro | Why it matters |
|---|---|
| **Stateless** | No session store on every request |
| **Portable** | Works across services, domains, and languages |
| **Standard** | Libraries everywhere; JWKS for key discovery |
| **Delegable** | Can carry scopes/roles for downstream services |
| **Short-lived** | Limits the damage of a stolen token |
| **Works with microservices** | Each service verifies independently |

---

## 5. Cons (the important part)

| Con | Detail | Mitigation |
|---|---|---|
| **Revocation is hard** | A signed token is valid until `exp` | Short expiry + refresh rotation + `jti` denylist |
| **Stolen token = access** | Bearer tokens are passwords | HTTPS only, HttpOnly cookies, token binding, DPoP |
| **Payload is readable** | Base64url ≠ encryption | No secrets/PII in claims |
| **Size** | Grows with claims; sent on every request | Keep claims minimal |
| **Stale claims** | Role changes don't apply until expiry | Short expiry, token version, re-fetch |
| **Key management** | Rotation, JWKS, HS vs RS confusion | Use `kid`, publish JWKS, allowlist algorithms |
| **Logout is client-side** | Server can't "delete" a stateless token | Denylist or short expiry |
| **XSS/CSRF** | Storage choice changes the attack | HttpOnly + SameSite cookies; CSRF tokens |
| **Algorithm confusion** | `alg: none`, RS256→HS256 attacks | Allowlist algorithms, verify with the right key type |
| **Overuse** | JWTs are not a session database | Use sessions when you need central control |

### Session vs JWT

| | Session cookie | JWT |
|---|---|---|
| State | Server-side store | Client-side token |
| Revocation | Immediate (delete session) | Hard |
| Scaling | Shared store (Redis/DB) | No shared store |
| Size | Small cookie | Larger header |
| Logout | Server deletes session | Client discards token |
| Best for | Monoliths, admin apps, strong revocation | APIs, microservices, short-lived access |

> A common production pattern: **JWT access token + server-side refresh token/session**. You get stateless verification for most requests and real revocation for the refresh path.

---

## 6. Best practices

1. **Short-lived access tokens** — 5–15 minutes.
2. **Refresh token rotation** — one-time use, detect reuse, revoke the family.
3. **HTTPS only** — never send tokens over plaintext.
4. **Store safely** — `HttpOnly; Secure; SameSite=Lax/Strict` cookies, or memory for SPAs. Avoid `localStorage` for long-lived tokens.
5. **Validate everything** — signature, `alg`, `exp`, `nbf`, `iss`, `aud`, `sub`.
6. **Allowlist algorithms** — never trust the `alg` header blindly.
7. **Use `kid` + JWKS** — rotate keys without redeploying every service.
8. **Keep claims minimal** — IDs and scopes, not profiles.
9. **Add `jti`** — enables denylisting and audit.
10. **Clock skew** — allow a few seconds of leeway.
11. **Don't implement crypto** — use a maintained library.
12. **Logout** — short expiry, refresh revocation, optional denylist.
13. **CSRF** — if tokens are in cookies, protect state-changing endpoints.
14. **Audience separation** — an API token must not be accepted by another service.

---

## 7. Code examples

### Node.js

```js
import jwt from "jsonwebtoken";

// Sign (asymmetric)
const token = jwt.sign(
  { sub: user.id, role: "admin" },
  privateKey,
  {
    algorithm: "RS256",
    expiresIn: "15m",
    issuer: "https://auth.example.com",
    audience: "api.example.com",
    jwtid: crypto.randomUUID(),
  }
);

// Verify
try {
  const payload = jwt.verify(token, publicKey, {
    algorithms: ["RS256"],
    issuer: "https://auth.example.com",
    audience: "api.example.com",
  });
} catch (err) {
  // invalid signature, expired, wrong audience, ...
}
```

### Python

```python
import jwt  # PyJWT

token = jwt.encode(
    {"sub": user_id, "role": "admin"},
    private_key,
    algorithm="RS256",
    headers={"kid": "2024-01"},
)

payload = jwt.decode(
    token,
    public_key,
    algorithms=["RS256"],
    audience="api.example.com",
    issuer="https://auth.example.com",
)
```

### Verify with JWKS

```js
import { createRemoteJWKSet, jwtVerify } from "jose";

const JWKS = createRemoteJWKSet(new URL("https://auth.example.com/.well-known/jwks.json"));

const { payload } = await jwtVerify(token, JWKS, {
  issuer: "https://auth.example.com",
  audience: "api.example.com",
});
```

---

## 8. Common attacks

| Attack | How it works | Defense |
|---|---|---|
| **`alg: none`** | Attacker removes the signature and sets `alg` to `none` | Reject `none`; allowlist algorithms |
| **RS256 → HS256 confusion** | Attacker signs with the public key as an HMAC secret | Pin the algorithm and key type |
| **Weak HMAC secret** | Brute-force the shared secret | Long random secret; prefer asymmetric |
| **`kid` injection** | `kid` points to a file/SQL/path | Validate `kid` against a known key set |
| **Expired token accepted** | Library not validating `exp` | Always validate `exp`/`nbf` |
| **Wrong audience** | Token for service A replayed to service B | Validate `aud` |
| **XSS steals token** | Token in `localStorage` | HttpOnly cookies, CSP, short expiry |
| **CSRF** | Cookie sent automatically | SameSite + CSRF token |
| **Replay** | Stolen bearer token reused | Short expiry, DPoP, token binding |

PortSwigger has excellent labs for these: <https://portswigger.net/web-security/jwt>

---

## 9. When *not* to use JWTs

- You need **immediate revocation** (banking, admin consoles) → server sessions.
- You need **central logout across all devices** → session store.
- The token would be **huge** → opaque token + introspection.
- You're building a **monolith with a single backend** → a session cookie is simpler.
- You need **confidential claims** in the token → JWE, or keep them server-side.

JWTs are a tool for **stateless verification**, not a universal auth solution.

---

## 10. Further reading

**Specs**
- RFC 7519 — JWT: <https://www.rfc-editor.org/rfc/rfc7519>
- RFC 8725 — JWT Best Current Practices: <https://www.rfc-editor.org/rfc/rfc8725>
- RFC 7515 — JWS: <https://www.rfc-editor.org/rfc/rfc7515>
- RFC 7516 — JWE: <https://www.rfc-editor.org/rfc/rfc7516>
- RFC 7517 — JWK: <https://www.rfc-editor.org/rfc/rfc7517>
- RFC 7518 — JWA: <https://www.rfc-editor.org/rfc/rfc7518>

**Guides**
- JWT.io introduction: <https://jwt.io/introduction>
- OWASP JWT cheat sheet: <https://cheatsheetseries.owasp.org/cheatsheets/JSON_Web_Token_Cheat_Sheet.html>
- OWASP Authentication cheat sheet: <https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html>
- PortSwigger JWT attacks: <https://portswigger.net/web-security/jwt>
- Auth0 token best practices: <https://auth0.com/docs/secure/tokens/token-best-practices>
- OAuth 2.0 Security Best Current Practice: <https://www.rfc-editor.org/rfc/rfc9700>
