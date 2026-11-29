import { database } from "../server/db.mjs";
import { handle } from "../server/http.mjs";
export default async function handler(req, res) {
  let db;
  try {
    db = await database();
  } catch {}
  const origin = process.env.APP_ORIGIN || "https://www.bearsfarm-niigata.com";
  const request = new Request(new URL(req.url, origin), {
    method: req.method,
    headers: req.headers,
    ...(req.method === "POST"
      ? {
          body:
            typeof req.body === "string"
              ? req.body
              : JSON.stringify(req.body ?? {}),
        }
      : {}),
  });
  const r = await handle(request, { db });
  res.writeHead(r.status, r.headers);
  res.end(JSON.stringify(r.body));
}
