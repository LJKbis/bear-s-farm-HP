import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { database, migrate } from "../server/db.mjs";
import { handle } from "../server/http.mjs";
process.env.APP_ORIGIN ??= "http://localhost:4173";
const db = await database();
await migrate(db);
const root = resolve("dist");
createServer(async (req, res) => {
  try {
    const u = new URL(req.url, process.env.APP_ORIGIN);
    if (u.pathname === "/api/commerce") {
      const chunks = [];
      let length = 0;
      for await (const c of req) {
        length += c.length;
        if (length > 16384) {
          res.writeHead(413);
          res.end();
          return;
        }
        chunks.push(c);
      }
      const request = new Request(u, {
        method: req.method,
        headers: req.headers,
        ...(req.method === "POST" ? { body: Buffer.concat(chunks) } : {}),
      });
      const out = await handle(request, { db });
      res.writeHead(out.status, out.headers);
      res.end(JSON.stringify(out.body));
      return;
    }
    const path = resolve(
      root,
      "." + decodeURIComponent(u.pathname === "/" ? "/index.html" : u.pathname),
    );
    if (!path.startsWith(root + "/")) {
      res.writeHead(404);
      res.end();
      return;
    }
    const types = {
      ".html": "text/html; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".webp": "image/webp",
      ".png": "image/png",
      ".pdf": "application/pdf",
    };
    const data = await readFile(path);
    res.writeHead(200, {
      "Content-Type": types[extname(path)] ?? "application/octet-stream",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "no-store",
    });
    res.end(data);
  } catch {
    res.writeHead(404);
    res.end("Not found");
  }
}).listen(4173, "127.0.0.1", () =>
  console.log("Local: http://localhost:4173/shop.html"),
);
