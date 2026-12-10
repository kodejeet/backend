// Building a REST API from scratch with Express and a JSON file.
//
// This is the "mock database" stage: the API shape is real, persistence is a
// file so you can focus on routing, status codes, and serialization.
//
// Run: node 04-rest-api-mock.js
// Try:
//   curl -s localhost:1111/api/users | jq
//   curl -s localhost:1111/users
//   curl -s -X POST localhost:1111/api/users -H 'content-type: application/json' \
//     -d '{"first_name":"Ada","last_name":"Lovelace","email":"ada@example.com"}'

const express = require("express");
const fs = require("node:fs");
const path = require("node:path");

const app = express();
const PORT = Number(process.env.PORT || 1111);
const DATA_FILE = path.join(__dirname, "MOCK_DATA.json");

let users = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));

// WHY: body parsers are middleware. Without them `req.body` is undefined.
app.use(express.urlencoded({ extended: false }));
app.use(express.json());

function persist() {
  // PROD: use a database transaction; a file write is not atomic across processes.
  fs.writeFileSync(DATA_FILE, JSON.stringify(users, null, 2));
}

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[char]));
}

// Web view (server-side rendering of a simple list).
app.get("/users", (req, res) => {
  const html = `
    <ul>
      ${users.map((user) => `<li>${escapeHTML(user.first_name)} ${escapeHTML(user.last_name || "")}</li>`).join("")}
    </ul>`;
  res.type("html").send(html);
});

// JSON API.
app.get("/api/users", (req, res) => {
  res.json(users);
});

app.route("/api/users/:id")
  .get((req, res) => {
    const user = users.find((item) => item.id === Number(req.params.id));
    if (!user) return res.status(404).json({ error: "User not found" });
    return res.json(user);
  })
  .patch((req, res) => {
    const id = Number(req.params.id);
    const index = users.findIndex((item) => item.id === id);
    if (index === -1) return res.status(404).json({ error: "User not found" });

    const allowed = ["first_name", "last_name", "email", "gender", "job_title"];
    for (const key of allowed) {
      if (req.body[key] !== undefined) users[index][key] = req.body[key];
    }

    persist();
    return res.json({ status: "success", user: users[index] });
  })
  .delete((req, res) => {
    const id = Number(req.params.id);
    const next = users.filter((item) => item.id !== id);
    if (next.length === users.length) return res.status(404).json({ error: "User not found" });

    users = next;
    persist();
    return res.status(204).send();
  });

app.post("/api/users", (req, res) => {
  const { first_name, last_name, email } = req.body;
  if (!first_name || !email) {
    return res.status(400).json({ error: "first_name and email are required" });
  }

  const nextId = users.reduce((max, user) => Math.max(max, user.id), 0) + 1;
  const user = { id: nextId, first_name, last_name: last_name || "", email };
  users.push(user);
  persist();

  return res.status(201).json({ status: "success", id: nextId, user });
});

app.listen(PORT, () => console.log(`Server started at http://localhost:${PORT}`));
