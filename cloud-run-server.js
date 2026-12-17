// Cloud Run entrypoint for the 9Router Cloud Edition.
//
// Starts the Next.js standalone server and drains in-flight requests on
// SIGTERM. Unlike custom-server.js, it does NOT rewrite or strip forwarding
// headers: Cloud Run terminates TLS at its front end and the Cloud Edition
// reads client IP / HTTPS scheme from X-Forwarded-For and X-Forwarded-Proto
// with CLOUD_TRUST_PROXY=true.

const http = require("http");
const fs = require("fs");
const path = require("path");

const originalCreateServer = http.createServer.bind(http);
const servers = new Set();

http.createServer = (...args) => {
  const server = originalCreateServer(...args);
  servers.add(server);
  server.once("close", () => servers.delete(server));
  return server;
};

const siblingServer = path.join(__dirname, "server.js");
const repoStandalone = path.join(__dirname, ".next", "standalone", "server.js");
const standalone = fs.existsSync(siblingServer)
  ? siblingServer
  : fs.existsSync(repoStandalone)
    ? repoStandalone
    : null;
if (!standalone) {
  console.error("[cloud-run] server.js not found. Build the app or run this script from the standalone output.");
  process.exit(1);
}
if (standalone === repoStandalone) {
  // Next standalone resolves .next/static and public relative to its own dir.
  process.chdir(path.dirname(repoStandalone));
}

require(standalone);

let shuttingDown = false;

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[cloud-run] ${signal} received; draining ${servers.size} HTTP server(s)`);
  // Cloud Run sends SIGTERM, then SIGKILL after a 10 second grace period.
  const force = setTimeout(() => process.exit(0), 8000);
  force.unref();
  if (servers.size === 0) {
    process.exit(0);
    return;
  }
  let remaining = servers.size;
  for (const server of servers) {
    if (typeof server.closeIdleConnections === "function") server.closeIdleConnections();
    server.close(() => {
      remaining -= 1;
      if (remaining <= 0) process.exit(0);
    });
  }
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
