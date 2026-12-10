const express = require("express");
const { connectMongoDb } = require("./connection");
const { logReqRes } = require("./middlewares");
const userRouter = require("./routes/user");

const PORT = Number(process.env.PORT || 1111);
const MONGO_URI = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/xyz-app-1";

const app = express();

// WHY: parse JSON bodies. `urlencoded` is kept for HTML form posts.
app.use(express.json());
app.use(express.urlencoded({ extended: false }));

// WHY: a request logger is a middleware: it wraps every route without the
// controllers knowing about it.
app.use(logReqRes(process.env.ACCESS_LOG || "access.log"));

app.get("/health", (req, res) => {
  res.json({ ok: true, uptimeSeconds: Math.round(process.uptime()) });
});

app.use("/api/users", userRouter);

// Central error handler. Express 5 forwards rejected async handlers here.
app.use((error, req, res, next) => {
  console.error(error);
  if (res.headersSent) return next(error);
  const status = error.status || 500;
  res.status(status).json({ error: status === 500 ? "Internal server error" : error.message });
});

async function main() {
  await connectMongoDb(MONGO_URI);
  console.log("MongoDB connected");
  app.listen(PORT, () => console.log(`Server started at http://localhost:${PORT}`));
}

main().catch((error) => {
  console.error("Failed to start:", error.message);
  process.exit(1);
});
