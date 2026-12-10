/**
 * Authentication demo — intentionally simple, intentionally insecure.
 *
 * This is the "before" picture: credentials in headers, hardcoded values, no
 * hashing, no sessions, no rate limiting. Compare it with the JWT and OWASP
 * labs to see what a real auth flow needs.
 *
 * Run: node authentication-demo.js
 * Try:
 *   curl -i 'localhost:3000/health-checkup?kidneyKid=1' \
 *     -H 'username: anon404' -H 'password: pass'
 */
const express = require("express");

const app = express();

const PORT = Number(process.env.PORT || 3000);
const DEMO_USER = process.env.DEMO_USER || "anon404";
const DEMO_PASSWORD = process.env.DEMO_PASSWORD || "change-me";

app.get("/health-checkup", function (req, res) {
  const username = req.headers.username;
  const password = req.headers.password;
  const kidneyId = req.query.kidneyKid;

  if (username !== DEMO_USER || password !== DEMO_PASSWORD) {
    return res.status(401).json({ msg: "Invalid credentials" });
  }

  if (kidneyId !== "1" && kidneyId !== "2") {
    return res.status(400).json({ msg: "kidneyKid must be 1 or 2" });
  }

  res.json({ msg: "Your kidney is fine." });
});

app.listen(PORT, () => console.log(`Auth demo on http://localhost:${PORT}`));
