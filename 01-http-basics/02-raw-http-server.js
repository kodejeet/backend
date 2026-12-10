// Raw HTTP server with a hand-written router and request log.
//
// Run: node 02-raw-http-server.js
// Try:
//   curl -i localhost:8000/
//   curl -i 'localhost:8000/about?myname=kode'
//   curl -i -X POST localhost:8000/signup
//   curl -i localhost:8000/nope
//
// HTTP is a text protocol: a request line, headers, a blank line, and an
// optional body. `node:http` parses the bytes for us; we still have to route,
// set status codes, and write the response.

const http = require("node:http");
const fs = require("node:fs");
const { URL } = require("node:url");

const PORT = Number(process.env.PORT || 8000);
const LOG_FILE = process.env.LOG_FILE || "access.log";

const server = http.createServer((req, res) => {
  if (req.url === "/favicon.ico") {
    res.writeHead(204);
    return res.end();
  }

  // WHY: `new URL` parses the path and query safely. `url.parse` still works
  // but is legacy; prefer the WHATWG URL API in new code.
  const url = new URL(req.url, `http://${req.headers.host || `localhost:${PORT}`}`);

  const line = `${new Date().toISOString()} ${req.method} ${url.pathname}${url.search}\n`;
  fs.appendFile(LOG_FILE, line, (error) => {
    if (error) console.error("log write failed:", error.message);
  });

  // A tiny route table. Real routers add path params, middleware, and 405s.
  if (req.method === "GET" && url.pathname === "/") {
    return send(res, 200, "HomePage");
  }

  if (req.method === "GET" && url.pathname === "/about") {
    const name = url.searchParams.get("myname") || "anonymous";
    return send(res, 200, `Hi, ${name}`);
  }

  if (req.method === "GET" && url.pathname === "/search") {
    const query = url.searchParams.get("search_query") || "";
    return send(res, 200, `Here are your results for: ${query}`);
  }

  if (url.pathname === "/signup") {
    if (req.method === "GET") return send(res, 200, "This is a Signup Form");
    if (req.method === "POST") return send(res, 201, "Success");
    return send(res, 405, "Method Not Allowed", { Allow: "GET, POST" });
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
  console.log(`Raw HTTP server on http://localhost:${PORT}`);
  console.log(`Requests are appended to ${LOG_FILE}`);
});
