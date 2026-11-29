import {
  createService,
  HttpError,
  equal,
  hash,
  session,
  validSession,
} from "./core.mjs";
import { publicProducts, listProducts, saveProduct } from "./products.mjs";
const env = () => ({
  enabled: process.env.COMMERCE_ENABLED === "true",
  paymentsEnabled: process.env.PAYMENTS_ENABLED === "true",
  live: process.env.PAYJP_LIVE_ENABLED === "true",
  publicKey: process.env.PAYJP_PUBLIC_KEY,
  webhookToken: process.env.PAYJP_WEBHOOK_TOKEN,
});
export async function payjp(method, path, body, key) {
  const secret = process.env.PAYJP_SECRET_KEY;
  if (
    !secret ||
    !process.env.PAYJP_PUBLIC_KEY ||
    (secret.startsWith("sk_live_") && process.env.PAYJP_LIVE_ENABLED !== "true")
  )
    throw new HttpError(503, "決済接続は準備中です。");
  const r = await fetch(`https://api.pay.jp/v2/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${secret}`,
      "Content-Type": "application/json",
      ...(key ? { "Idempotency-Key": key } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(6000),
  });
  if (!r.ok)
    throw new HttpError(
      502,
      "決済会社への接続を確認できませんでした。同じ注文から再度お試しください。",
    );
  return r.json();
}
export async function handle(req, { db, pay = payjp, config = env() } = {}) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  };
  try {
    const u = new URL(req.url);
    const action = u.searchParams.get("action");
    if (req.method === "GET" && action === "catalog")
      return {
        status: 200,
        headers,
        body: {
          products: db ? await publicProducts(db) : [],
          enabled: Boolean(db) && config.enabled,
          paymentsEnabled: config.paymentsEnabled,
        },
      };
    if (!["GET", "POST"].includes(req.method))
      throw new HttpError(405, "対応していない操作です。");
    const mutation = req.method === "POST";
    if (mutation && action !== "webhook") {
      if (
        !process.env.APP_ORIGIN ||
        req.headers.get("origin") !== process.env.APP_ORIGIN
      )
        throw new HttpError(403, "送信元を確認できません。");
      if (!req.headers.get("content-type")?.startsWith("application/json"))
        throw new HttpError(415, "JSON形式で送信してください。");
    }
    let b = {};
    if (mutation) {
      const raw = await req.text();
      if (Buffer.byteLength(raw) > 16384)
        throw new HttpError(413, "送信内容が大きすぎます。");
      try {
        b = JSON.parse(raw);
      } catch {
        throw new HttpError(400, "入力形式が不正です。");
      }
    }
    if (!db) throw new HttpError(503, "受付システムは準備中です。");
    // Persist limits across serverless instances; trust only Vercel's overwritten client-IP header.
    if (action === "login" || action === "submit") {
      const ip = process.env.VERCEL
        ? (req.headers.get("x-vercel-forwarded-for") ?? "unknown")
        : "local";
      const bucket = `${action}:${hash(ip)}:${Math.floor(Date.now() / 3600000)}`;
      const r = await db.query(
        "INSERT INTO rate_limits(bucket,hits) VALUES($1,1) ON CONFLICT(bucket) DO UPDATE SET hits=rate_limits.hits+1 RETURNING hits",
        [bucket],
      );
      if (r.rows[0].hits > (action === "login" ? 10 : 30))
        throw new HttpError(429, "時間をおいてお試しください。");
    }
    const cookie = req.headers
      .get("cookie")
      ?.split(";")
      .map((s) => s.trim())
      .find((s) => s.startsWith("bf_admin="))
      ?.slice(9);
    const secret = process.env.SESSION_SECRET;
    const admin = validSession(cookie, secret);
    const cookieFlags = `HttpOnly; SameSite=Strict; Path=/api/commerce; ${process.env.APP_ORIGIN?.startsWith("https:") ? "Secure; " : ""}`;
    if (action === "login" && mutation) {
      if (
        !secret ||
        secret.length < 32 ||
        !process.env.ADMIN_PASSWORD ||
        process.env.ADMIN_PASSWORD.length < 16
      )
        throw new HttpError(503, "管理者設定が未完了です。");
      if (
        !equal(hash(String(b.password ?? "")), hash(process.env.ADMIN_PASSWORD))
      )
        throw new HttpError(401, "認証に失敗しました。");
      headers["Set-Cookie"] =
        `bf_admin=${session(secret, Date.now() + 3600000)}; ${cookieFlags}Max-Age=3600`;
      return { status: 200, headers, body: { ok: true } };
    }
    if (action === "logout" && mutation) {
      headers["Set-Cookie"] = `bf_admin=; ${cookieFlags}Max-Age=0`;
      return { status: 200, headers, body: { ok: true } };
    }
    const service = createService({ db, pay, config });
    let result;
    const token =
      req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
    if (action === "submit" && mutation) result = await service.submit(b);
    else if (action === "order" && req.method === "GET")
      result = await service.order(u.searchParams.get("id"), token);
    else if (action === "pay" && mutation)
      result = await service.pay(b.id, token, b.revision);
    else if (action === "accept-invoice" && mutation)
      result = await service.acceptInvoice(b.id, token, b.revision);
    else if (action === "webhook" && mutation)
      result = await service.webhook(
        b,
        req.headers.get("x-payjp-webhook-token"),
      );
    else {
      if (!admin) throw new HttpError(401, "管理者ログインが必要です。");
      if (action === "products" && !mutation) result = await listProducts(db);
      else if (action === "save-product" && mutation)
        result = await saveProduct(db, b);
      else if (action === "orders" && !mutation) result = await service.list();
      else if (action === "invoices" && !mutation)
        result = await service.invoices();
      else if (action === "quote" && mutation) result = await service.quote(b);
      else if (action === "ship" && mutation) result = await service.ship(b);
      else if (action === "cancel" && mutation)
        result = await service.cancel(b.id);
      else if (action === "close-month" && mutation)
        result = await service.closeMonth(b);
      else if (action === "settle-invoice" && mutation)
        result = await service.settleInvoice(b.id);
      else throw new HttpError(404, "操作が見つかりません。");
    }
    return { status: 200, headers, body: result };
  } catch (e) {
    return {
      status: e instanceof HttpError ? e.status : 503,
      headers,
      body: {
        error:
          e instanceof HttpError
            ? e.message
            : "ただいま接続できません。時間をおいて再度お試しください。",
      },
    };
  }
}
