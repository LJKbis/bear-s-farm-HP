import { seedProducts } from "./products.mjs";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFile } from "node:fs/promises";
let instance;
export async function database() {
  if (instance) return instance;
  if (!process.env.DATABASE_URL) {
    if (process.env.VERCEL || process.env.NODE_ENV === "production")
      throw new Error("DATABASE_URL required");
    const { DatabaseSync } = await import("node:sqlite");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(".local", { recursive: true });
    const db = new DatabaseSync(".local/orders.sqlite");
    db.exec("PRAGMA journal_mode=WAL");
    instance = sqliteAdapter(db);
  } else {
    const { default: pg } = await import("pg");
    const pool = new pg.Pool({
      connectionString: process.env.DATABASE_URL,
      max: 3,
      connectionTimeoutMillis: 5000,
    });
    instance = {
      query: (q, p = []) => pool.query(q, p),
      async transaction(fn) {
        const c = await pool.connect();
        try {
          await c.query("BEGIN");
          await c.query("SELECT pg_advisory_xact_lock(73542109)");
          const out = await fn({ query: (q, p = []) => c.query(q, p) });
          await c.query("COMMIT");
          return out;
        } catch (e) {
          await c.query("ROLLBACK");
          throw e;
        } finally {
          c.release();
        }
      },
    };
  }
  return instance;
}
export function sqliteAdapter(db) {
  const context = new AsyncLocalStorage();
  let queue = Promise.resolve();
  function schedule(fn) {
    if (context.getStore()) return fn();
    const next = queue.then(fn);
    queue = next.catch(() => {});
    return next;
  }
  return {
    async query(sql, params = []) {
      return schedule(() => {
        const values = [];
        const q = sql.replace(/\$(\d+)/g, (_, n) => {
          values.push(params[Number(n) - 1]);
          return "?";
        });
        const s = db.prepare(q);
        if (/^\s*(SELECT|WITH)/i.test(q) || /RETURNING/i.test(q))
          return { rows: s.all(...values) };
        const r = s.run(...values);
        return { rows: [], rowCount: Number(r.changes) };
      });
    },
    async transaction(fn) {
      return schedule(() =>
        context.run(true, async () => {
          db.exec("BEGIN IMMEDIATE");
          try {
            const out = await fn(this);
            db.exec("COMMIT");
            return out;
          } catch (e) {
            db.exec("ROLLBACK");
            throw e;
          }
        }),
      );
    },
  };
}
export async function migrate(db) {
  for (const sql of (
    await readFile(new URL("./schema.sql", import.meta.url), "utf8")
  )
    .split(";")
    .filter((s) => s.trim()))
    await db.query(sql);
  await seedProducts(db);
}
