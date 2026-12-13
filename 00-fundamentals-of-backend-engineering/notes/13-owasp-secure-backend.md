# Building Secure Backend Applications (OWASP)

**My prediction** — My demo session can load `/api/me`. Saving a note still gets a 403. Which checks did the first request actually exercise?

<details><summary>Check my reasoning</summary>

The server found a session for the first request. The write path also checks a CSRF header against the session. Passing the read tells me nothing about that comparison. I inspect the response and locate the exact return statement before changing any code.

</details>

In [lab 09](../code/09-owasp/README.md) I draw one row each for an anonymous read, a signed-in read and my own create request. I mark where session lookup, request validation and ownership happen in [the handler](../code/09-owasp/server.js).

---

## 1. The OWASP Top 10 (2021)

| ID | Category | Backend example |
|---|---|---|
| **A01** | Broken Access Control | `GET /users/123` returns another user's data; missing role check |
| **A02** | Cryptographic Failures | Passwords hashed with MD5; HTTP instead of HTTPS; hardcoded keys |
| **A03** | Injection | SQL/NoSQL/OS/LDAP/template injection via unsanitized input |
| **A04** | Insecure Design | No threat model; unlimited password reset; business-logic abuse |
| **A05** | Security Misconfiguration | Default creds, verbose stack traces, open S3 bucket, missing headers |
| **A06** | Vulnerable and Outdated Components | Old framework, unpatched base image, abandoned dependency |
| **A07** | Identification and Authentication Failures | Credential stuffing, no MFA, weak session handling |
| **A08** | Software and Data Integrity Failures | Unsigned updates, insecure deserialization, compromised CI/CD |
| **A09** | Security Logging and Monitoring Failures | No audit trail, no alerts, secrets in logs |
| **A10** | Server-Side Request Forgery (SSRF) | User-supplied URL fetches `169.254.169.254` metadata |

---

## 2. Defense in depth

```mermaid
flowchart LR
    C["Client"] --> W["WAF / rate limit"]
    W --> N["AuthN<br/>who are you?"]
    N --> Z["AuthZ<br/>are you allowed?"]
    Z --> V["Input validation<br/>schema + allowlist"]
    V --> H["Handler<br/>business logic"]
    H --> Q["Parameterized query"]
    Q --> DB["Database"]
    H --> E["Output encoding<br/>+ safe serialization"]
    E --> R["Response<br/>security headers"]
```

No single control is enough. The goal is that a failure in one layer doesn't become a breach.

---

## 3. The controls that matter most

### Authentication

- Hash passwords with **Argon2id** (preferred), bcrypt, or scrypt. Never SHA-256/MD5 alone.
- Enforce **MFA** for privileged accounts.
- Rate-limit login and password-reset endpoints.
- Use secure session cookies (`HttpOnly`, `Secure`, `SameSite`).
- Rotate refresh tokens; detect reuse.
- Don't build your own auth protocol; use OAuth 2.0 / OIDC correctly.

```python
# Argon2id
from argon2 import PasswordHasher
ph = PasswordHasher()
hash = ph.hash(password)
ph.verify(hash, password)
```

### Authorization

- **Deny by default.** Every endpoint needs an explicit check.
- Check **object-level** permissions, not just "is logged in".
- Don't trust client-supplied roles/IDs.
- Centralize policy (OPA, Casbin, or a well-tested library).

```text
GET /invoices/42  →  can(current_user, "read", invoice(42))?
```

### Input validation and injection

- Validate with a **schema** (JSON Schema, Zod, Pydantic) and **allowlists**.
- Use **parameterized queries** — never string concatenation.
- Encode output for the context (HTML, JSON, SQL, shell).
- Avoid `eval`, `exec`, dynamic `require`, and native deserialization of untrusted data.

```js
// Safe
await db.query("SELECT * FROM users WHERE email = $1", [email]);

// Never
await db.query(`SELECT * FROM users WHERE email = '${email}'`);
```

```python
# Safe
cur.execute("SELECT * FROM users WHERE email = %s", (email,))
```

### Secrets and crypto

- Store secrets in a secret manager (Vault, AWS Secrets Manager, SOPS), not in git.
- Use TLS 1.2+ everywhere, including internal traffic.
- Use AES-GCM or ChaCha20-Poly1305 for encryption at rest.
- Rotate keys; support `kid`/key versions.
- Never log secrets or tokens.

### Security headers

```nginx
add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
add_header X-Content-Type-Options "nosniff" always;
add_header X-Frame-Options "DENY" always;
add_header Referrer-Policy "strict-origin-when-cross-origin" always;
add_header Content-Security-Policy "default-src 'self'; object-src 'none'; frame-ancestors 'none'" always;
add_header Permissions-Policy "geolocation=(), camera=(), microphone=()" always;
```

Test at <https://securityheaders.com/>.

### Dependencies and supply chain

- Pin versions and commit lockfiles.
- Run **SCA** (Dependabot, Renovate, `npm audit`, `pip-audit`, OWASP Dependency-Check).
- Generate an **SBOM**.
- Scan container images (Trivy, Grype).
- Sign artifacts (Sigstore/cosign) and verify before deploy.
- Review CI/CD permissions; never expose long-lived cloud keys to PRs.

### SSRF

- Allowlist outbound destinations.
- Block link-local/metadata IPs (`169.254.169.254`, `fd00::/8`), loopback, and private ranges unless explicitly needed.
- Resolve DNS once and pin the IP; re-check after redirects.
- Put egress through a proxy with policy.

### Logging and monitoring

- Log **security events**: login success/failure, authorization failures, admin actions, input validation failures.
- Include request ID, user ID, IP, timestamp, outcome.
- Never log passwords, tokens, full card numbers, or PII.
- Alert on spikes: 401/403 rates, login failures, error rates, unusual egress.
- Keep an immutable audit trail for sensitive actions.

---

## 4. Threat modeling (do this before coding)

```mermaid
flowchart TD
    A["Define the system<br/>data flows + trust boundaries"] --> B["Identify threats<br/>STRIDE"]
    B --> C["Rate risk<br/>likelihood × impact"]
    C --> D["Choose mitigations"]
    D --> E["Verify with tests / review"]
    E --> A
```

**STRIDE:**

| Threat | Example |
|---|---|
| **S**poofing | Stolen session cookie |
| **T**ampering | Modified request body / JWT |
| **R**epudiation | No audit log for a transfer |
| **I**nformation disclosure | Stack trace leaks DB schema |
| **D**enial of service | Unbounded query / regex |
| **E**levation of privilege | IDOR to admin endpoint |

---

## 5. Backend security checklist

### Design
- [ ] Threat model exists and is reviewed.
- [ ] Trust boundaries drawn (client, API, DB, third parties).
- [ ] Abuse cases considered (rate limits, quotas, replay).
- [ ] Least privilege for every service and DB user.

### Code
- [ ] Parameterized queries everywhere.
- [ ] Schema validation on every input.
- [ ] Output encoding on every response context.
- [ ] AuthZ check on every endpoint and object.
- [ ] No secrets in code, logs, or error messages.
- [ ] Safe deserialization / no `eval`.
- [ ] File upload validation (type, size, content, storage isolation).

### Crypto
- [ ] TLS 1.2+ with modern ciphers.
- [ ] Argon2id/bcrypt for passwords.
- [ ] Keys in a secret manager, rotated.
- [ ] No custom crypto.

### Config
- [ ] Security headers enabled.
- [ ] Debug mode off in production.
- [ ] Default accounts removed.
- [ ] Database not publicly reachable.
- [ ] Error responses don't leak internals.

### Operations
- [ ] Dependency scanning in CI.
- [ ] Container/image scanning.
- [ ] Audit logs + alerts.
- [ ] Backups encrypted and tested.
- [ ] Incident response runbook.

---

## 6. Common backend mistakes

| Mistake | Consequence | Fix |
|---|---|---|
| Trusting `userId` from the request body | IDOR | Derive identity from the session/token |
| `SELECT *` + string interpolation | SQL injection | Parameterized queries |
| Returning stack traces | Info leak | Generic error + request ID |
| JWT in `localStorage` | XSS token theft | HttpOnly cookie or memory + CSP |
| No rate limit on login | Credential stuffing | Rate limit + MFA + lockout |
| Long-lived cloud keys in CI | Supply-chain breach | OIDC federation, short-lived creds |
| Open S3 bucket | Data leak | Block public access, least privilege |
| Fetching arbitrary URLs | SSRF | Allowlist + metadata IP block |
| Logging full requests | PII/secrets leak | Redact, structured logging |
| `verify=False` in TLS clients | MITM | Proper CA validation |

---

## 7. Further reading

- OWASP Top 10: <https://owasp.org/Top10/>
- OWASP Cheat Sheet Series: <https://cheatsheetseries.owasp.org/>
- OWASP ASVS (verification standard): <https://owasp.org/www-project-application-security-verification-standard/>
- OWASP SAMM (maturity model): <https://owasp.org/www-project-samm/>
- OWASP ZAP (scanner): <https://www.zaproxy.org/>
- OWASP Dependency-Check: <https://owasp.org/www-project-dependency-check/>
- OWASP Juice Shop (practice): <https://owasp.org/www-project-juice-shop/>
- OWASP WebGoat (practice): <https://owasp.org/www-project-webgoat/>
- PortSwigger Web Security Academy: <https://portswigger.net/web-security>
- CWE Top 25: <https://cwe.mitre.org/top25/>
- Security headers test: <https://securityheaders.com/>
- Mozilla SSL configuration: <https://ssl-config.mozilla.org/>
