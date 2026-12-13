"use strict";

// My handler needs a JSON object. I check byte size, syntax and shape
// separately so the caller can still send a useful error before closing.
module.exports = function readJSON(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    const fail = (status, message) => reject(Object.assign(new Error(message), { status }));
    req.on("data", chunk => {
      if (size > limit) return;
      size += chunk.length;
      if (size > limit) return fail(413, "Request body too large");
      chunks.push(chunk);
    });
    req.on("error", reject);
    req.on("end", () => {
      if (size > limit) return;
      if (!size) return fail(400, "Expected a JSON object");
      let value;
      try {
        value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return fail(400, "Body must be valid JSON");
      }
      if (value === null || Array.isArray(value) || typeof value !== "object") {
        return fail(400, "Expected a JSON object");
      }
      resolve(value);
    });
  });
};
