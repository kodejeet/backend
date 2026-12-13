# 04 — JSON Web Tokens (JWT)

**My prediction** — I start with no session, then sign in as the demo user. What statuses should I see for the anonymous profile, my own profile and the admin page?

<details><summary>Check my reasoning</summary>

I expect 401, 200 and 403. First I have no identity. Then the server accepts my demo identity. The final request reaches a role check and my user role doesn't have admin permission. Repeating the login as the same user won't change that role.

</details>

I find both decisions in [server.js](server.js). In the decode exercise below I ask which line checks a signature. If all I can point at is a Base64 decoder, I haven't verified anything.

## Concept

The signed JWT in this lab has three base64url-encoded parts joined by dots.

```
header.payload.signature
```

- **Header:** `{"alg":"HS256","typ":"JWT"}`
- **Payload (claims):** `sub`, `role`, `iat`, `exp`, `jti`, `iss`, `aud`
- **Signature:** `HMAC-SHA256(header + "." + payload, secret)`

The signature proves **integrity and origin**, not secrecy. Anyone can decode the header and payload. Never put passwords, API keys, or personal data in a JWT payload.

This lab implements HS256 by hand so you can see exactly what libraries do, then exposes a tiny login/protected-route flow.

## Run it

```bash
cd 00-fundamentals-of-backend-engineering/code
npm run jwt
```

```bash
# Login
curl -s -X POST localhost:8080/api/login \
  -H 'content-type: application/json' \
  -d '{"username":"demo","password":"demo-password"}' | jq

# Save the token and call a protected route
TOKEN=$(curl -s -X POST localhost:8080/api/login \
  -H 'content-type: application/json' \
  -d '{"username":"demo","password":"demo-password"}' | jq -r .token)

curl -s localhost:8080/api/me -H "authorization: Bearer $TOKEN" | jq
curl -s localhost:8080/api/admin -H "authorization: Bearer $TOKEN" | jq   # 403

# Admin token
ADMIN=$(curl -s -X POST localhost:8080/api/login \
  -H 'content-type: application/json' \
  -d '{"username":"admin","password":"admin-password"}' | jq -r .token)
curl -s localhost:8080/api/admin -H "authorization: Bearer $ADMIN" | jq
```

Decode the token yourself:

```bash
TOKEN="$TOKEN" python3 - <<'PY'
import base64, json, os
token = os.environ["TOKEN"]
for part in token.split(".")[:2]:
    print(json.dumps(json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4))), indent=2))
PY
```

## What to observe

- The payload is readable without the secret.
- Changing one character of the payload produces `Invalid signature`.
- Deleting the signature or setting `alg` to `none` is rejected.
- An expired token is rejected (`TOKEN_TTL_SECONDS=1` to test).
- The login response sets an `HttpOnly` cookie as well as returning the token.

## Attacks and defences

| Attack | Defence |
|---|---|
| `alg: none` | Pin the expected algorithm; never trust the header |
| Weak HMAC secret | 256-bit random secret, rotated and stored in a secret manager |
| Token theft via XSS | `HttpOnly` cookie; avoid `localStorage` for long-lived tokens |
| CSRF when using cookies | `SameSite=Strict/Lax`, CSRF tokens for cross-site flows |
| Replay after logout | Short expiry + server-side revocation list / token version |
| Sensitive data in payload | Put only identifiers and authorization claims in the token |
| Key confusion (RS256 → HS256) | Separate keys and algorithms; validate `alg` and key type |

## Pros and cons

**Pros**

- Stateless verification: no session lookup on every request.
- Works across services and languages.
- Good for short-lived access tokens and service-to-service auth.

**Cons**

- Cannot be revoked without extra state.
- Payload is visible.
- Easy to misconfigure (algorithm, expiry, storage).
- Gets large quickly; sent on every request.
- Not a session replacement by itself.

## Production guidance

- Access token: 5–15 minutes; refresh token: days/weeks, rotated on use.
- Store refresh tokens securely (HttpOnly cookie or secure storage), hash them server-side.
- Validate `iss`, `aud`, `exp`, `nbf`, and clock skew.
- Use `jose` or a maintained library; do not hand-roll crypto in production.
- Prefer asymmetric signing (RS256/EdDSA) when multiple services verify tokens without sharing the signing key.
- Add a `jti` and a revocation strategy for high-risk actions.

## Questions

1. What is the difference between signing and encrypting a token?
2. Why is `alg: none` dangerous?
3. Where would you store a token in a browser, and what does that choice expose you to?
4. How do you revoke a JWT before it expires?
5. When is a plain session cookie a better choice than a JWT?

## Going further

- Matching note: [JWT, its pros and cons](../../notes/08-jwt-pros-and-cons.md)
- [RFC 7519 — JWT](https://www.rfc-editor.org/rfc/rfc7519)
- [OWASP JWT Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/JSON_Web_Token_for_Java_Cheat_Sheet.html)
- [jwt.io](https://jwt.io/)
- [Auth0 — Refresh token rotation](https://auth0.com/docs/secure/tokens/refresh-tokens/refresh-token-rotation)
