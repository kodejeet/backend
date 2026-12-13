# 09 — Building secure backend applications (OWASP)

**My prediction** — I sign in to the notes demo and get a session cookie. I restart the Node process and reload my profile with the same browser. Where did the session go?

<details><summary>Check my reasoning</summary>

The cookie carries an ID. The server held the corresponding session in a JavaScript Map. Restarting replaces the Map, so my browser can still have the ID while the server has no matching session. The notes themselves also live in process memory.

</details>

In [server.js](server.js) I list what lives in the cookie, what lives in `sessions` and what lives in `notes`. If a second process handled the next request, which of those would it see?

## Concept

Security is not a library you install at the end. It is a set of controls placed at specific boundaries:

- **Authentication:** who are you?
- **Authorization:** what may you do?
- **Input handling:** never trust shape, size, type, or encoding.
- **Output handling:** encode for the context (HTML, JSON, SQL, shell).
- **Session management:** HttpOnly cookies, CSRF protection, rotation, expiry.
- **Error handling:** fail closed, log details server-side, return generic messages.
- **Rate limiting:** make brute force and scraping expensive.
- **Headers/CORS:** reduce browser attack surface.

This lab implements a small but deliberate subset with plain Node. It is not a complete security solution; the gaps are listed below.

## Run it

```bash
cd 00-fundamentals-of-backend-engineering/code
npm run owasp
```

```bash
curl -i localhost:8080/api/health

# Login and capture the cookie + CSRF token
jar=$(mktemp)
curl -i -c "$jar" -X POST localhost:8080/api/login \
  -H 'content-type: application/json' \
  -d '{"username":"demo","password":"demo-password"}'

# Use the session
curl -s -b "$jar" localhost:8080/api/me | jq

# Create a note (read the CSRF token from /api/me)
CSRF=$(curl -s -b "$jar" localhost:8080/api/me | jq -r .csrfToken)
curl -s -b "$jar" -X POST localhost:8080/api/notes \
  -H 'content-type: application/json' \
  -H "x-csrf-token: $CSRF" \
  -d '{"title":"Threat model","body":"Assets, actors, trust boundaries."}' | jq

# Try without the CSRF header -> 403
curl -i -b "$jar" -X POST localhost:8080/api/notes \
  -H 'content-type: application/json' \
  -d '{"title":"No token","body":"should fail"}'
rm -f -- "$jar"
```

## OWASP Top 10 (2021) mapping

| Risk | Control in this lab | Still needed in production |
|---|---|---|
| A01 Broken Access Control | Ownership check on `/api/notes/:id`; 404 for other users | Central policy engine, tests for every route, deny by default |
| A02 Cryptographic Failures | scrypt password hashing, HttpOnly cookie, HSTS behind TLS | Key management, TLS everywhere, secrets manager, rotation |
| A03 Injection | JSON validation; parameterized SQL example in comments | Use an ORM/query builder correctly; never concatenate SQL/shell |
| A04 Insecure Design | Small explicit trust boundaries; rate limits | Threat modelling, abuse-case tests, business-logic limits |
| A05 Security Misconfiguration | Security headers, CORS allowlist, no stack traces | Hardened images, least privilege, config review, dependency scanning |
| A06 Vulnerable Components | No dependencies in this lab | `npm audit`, Dependabot, SBOM, pin and patch |
| A07 Identification/Auth Failures | scrypt, uniform login errors, session expiry, CSRF | MFA, breached-password checks, account lockout, session rotation |
| A08 Software/Data Integrity | Input allowlists | Signed artifacts, lockfiles, CI provenance |
| A09 Logging/Monitoring | Structured request logs with request ID | Central logs, alerts, audit trail, PII redaction |
| A10 SSRF | No outbound fetches in this lab | URL allowlists, metadata-service blocks, network egress policy |

## What to observe

- Every response has `Content-Security-Policy`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, and `Permissions-Policy`.
- Login is rate-limited to 10 attempts/minute/IP; the generic limit is 100/minute/IP.
- Wrong username and wrong password return the same `401` message.
- The session cookie is `HttpOnly` and `SameSite=Strict` in the lab. `Secure` is commented out because the lab is HTTP; enable it behind TLS.
- This lab checks `x-csrf-token` on note writes. Its login and logout handlers are separate.
- Requesting another user's note returns `404`, not `403`.
- Errors return a generic message; stack traces are logged only in development.

## Remaining gaps (deliberate)

- No HTTPS listener (see lab 03).
- No MFA, password reset, email verification, or account lockout.
- In-memory sessions and notes; no distributed store.
- No persistent audit log.
- No Content-Security-Policy nonce/hash strategy for a real frontend.
- No dependency or container scanning.
- No secrets manager; demo passwords are in code.
- No SSRF/outbound-request surface because there are no outbound requests.

## Production checklist

- [ ] TLS everywhere; HSTS with a long max-age.
- [ ] Parameterized queries only; least-privilege DB user.
- [ ] Central authorization checks, tested per route.
- [ ] Argon2id/scrypt/bcrypt with tuned parameters.
- [ ] HttpOnly + Secure + SameSite cookies; rotate session IDs on login.
- [ ] CSRF protection for cookie-based flows.
- [ ] Rate limits and account lockout at the edge.
- [ ] Allowlist input validation and output encoding.
- [ ] Security headers and a strict CORS policy.
- [ ] Structured logs, audit events, alerts, PII redaction.
- [ ] Dependency scanning and patching.
- [ ] Backups, disaster recovery, and incident runbooks.

## Questions

1. Why is returning `404` instead of `403` sometimes safer?
2. Why is `HttpOnly` not enough to stop CSRF?
3. What is the difference between authentication and authorization?
4. Why must input validation happen on the server even if the client validates?
5. What does a Content-Security-Policy actually prevent?

## Going further

- Matching note: [Building secure backend applications (OWASP)](../../notes/13-owasp-secure-backend.md)
- [OWASP Top 10](https://owasp.org/www-project-top-ten/)
- [OWASP Cheat Sheet Series](https://cheatsheetseries.owasp.org/)
- [OWASP ASVS](https://owasp.org/www-project-application-security-verification-standard/)
- [MDN — Web security](https://developer.mozilla.org/en-US/docs/Web/Security)
