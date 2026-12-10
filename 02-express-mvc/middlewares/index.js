const fs = require("node:fs");
const path = require("node:path");

/**
 * Access-log middleware.
 *
 * WHY: logging before the response is sent cannot record the status code or
 * duration. Log on `finish` instead. This is intentionally simple; production
 * services use pino/winston and ship logs to a central store.
 */
function logReqRes(filename = "access.log") {
  const logPath = path.isAbsolute(filename) ? filename : path.join(process.cwd(), filename);

  return (req, res, next) => {
    const startedAt = process.hrtime.bigint();

    res.on("finish", () => {
      const ms = Number(process.hrtime.bigint() - startedAt) / 1e6;
      const line = `${new Date().toISOString()} ${req.ip} ${req.method} ${req.originalUrl} ${res.statusCode} ${ms.toFixed(2)}ms\n`;

      // PROD: use a non-blocking logger with rotation; appendFile is fine for a lab.
      fs.appendFile(logPath, line, (error) => {
        if (error) console.error("Failed to write access log:", error.message);
      });
    });

    next();
  };
}

module.exports = { logReqRes };
