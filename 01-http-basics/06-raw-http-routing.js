// Raw HTTP routing with a route table, status codes, and a log file.
//
// Run: node 06-raw-http-routing.js
// Try:
//   curl -i localhost:8000/
//   curl -i 'localhost:8000/about?myname=kode'
//   curl -i 'localhost:8000/search?search_query=backend'
//   curl -i localhost:8000/nope
//
// Compare with 02-raw-http-server.js: this version separates matching from
// handling, which is the core idea behind every web framework router.

const http = require("node:http");
const fs = require("node:fs");
const { URL } = require("node:url");

const PORT = Number(process.env.PORT || 8000);
const LOG_FILE = process.env.LOG_FILE || "access.log";

const routes = [
  { method: "GET", path: "/", handler: () => [200, "HomePage"] },
  {
    method: "GET",
    path: "/about",
    handler: ({ url }) => [200, `Hi, ${url.searchParams.get("myname") || "anonymous"}`],
  },
  {
    method: "GET",
    path: "/search",
    handler: ({ url }) => [200, `Here are your results for: ${url.searchParams.get("search_query") || ""}`],
  },
  { method: "GET", path: "/signup", handler: () => [200, "This is a Signup Form"] },
  { method: "POST", path: "/signup", handler: () => [201, "Success"] },
];

const server = http.createServer((req, res) => {
  if (req.url === "/favicon.ico") {
    res.writeHead(204);
    return res.end();
  }

  const url = new URL(req.url, `http://${req.headers.host || `localhost:${PORT}`}`);
  fs.appendFile(
    LOG_FILE,
    `${new Date().toISOString()} ${req.method} ${url.pathname}${url.search}\n`,
    (error) => error && console.error("log write failed:", error.message)
  );

  const route = routes.find((entry) => entry.method === req.method && entry.path === url.pathname);
  if (route) {
    const [status, body] = route.handler({ req, url });
    return send(res, status, body);
  }

  // Distinguish "path exists under another method" from "unknown path".
  const allowed = routes.filter((entry) => entry.path === url.pathname).map((entry) => entry.method);
  if (allowed.length) {
    return send(res, 405, "Method Not Allowed", { Allow: allowed.join(", ") });
  }

  return send(res, 404, "404 Not Found");
});

function send(res, status, body, headers = {}) {
  const payload = String(body);
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    ...headers,
  });
  res.end(payload);
}

server.listen(PORT, () => {
  console.log(`Route-table HTTP server on http://localhost:${PORT}`);
  console.log(`Routes: ${routes.map((route) => `${route.method} ${route.path}`).join(", ")}`);
});
