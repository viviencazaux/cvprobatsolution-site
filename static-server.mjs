import { createServer } from "node:http";
import { appendFile, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.argv[2] || 8084);
const host = process.argv[3] || "0.0.0.0";

// Servir uniquement les fichiers du site, même lorsque ce serveur tourne dans un dépôt Git.
const publicFiles = new Set([
  "index.html", "mentions-legales.html", "politique-confidentialite.html",
  "styles.css", "script.js", "animations.js", "legal-config.js", "robots.txt", "sitemap.xml",
]);
const asset = /^assets\/(?:fonts\/)?[a-zA-Z0-9_-]+\.(?:png|jpe?g|svg|webp|woff2|ico|txt)$/;
const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
  ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

const server = createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Content-Security-Policy", "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'");
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD" });
    res.end();
    return;
  }

  try {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/ping") {
      res.writeHead(200, { "Content-Type": contentTypes[".txt"] });
      res.end("CV PRO BAT SOLUTION OK");
      return;
    }

    const name = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname.slice(1));
    if (!publicFiles.has(name) && !asset.test(name)) throw new Error("Non-public file");
    const file = path.join(root, name);
    if (await realpath(file) !== file) throw new Error("Unexpected link");
    const data = await readFile(file);
    await appendFile(path.join(root, "access.log"),
      `${new Date().toISOString()} ${req.socket.remoteAddress} ${req.method} /${name}\n`);
    res.writeHead(200, { "Content-Type": contentTypes[path.extname(name)] });
    res.end(data);
  } catch {
    res.writeHead(404, { "Content-Type": contentTypes[".txt"] });
    res.end("Not found");
  }
});

server.listen(port, host, () => {
  console.log(`CV PRO BAT SOLUTION site: http://${host}:${port}/`);
});
