import {
  createHash,
  createHmac,
  timingSafeEqual,
  randomUUID,
} from "node:crypto";
import { catalog } from "./catalog.mjs";
import { HttpError } from "./errors.mjs";
export { HttpError } from "./errors.mjs";
import { listProducts } from "./products.mjs";
export const hash = (s) => createHash("sha256").update(s).digest("hex");
export const equal = (a, b) =>
  typeof a === "string" &&
  typeof b === "string" &&
  Buffer.byteLength(a) === Buffer.byteLength(b) &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b));
const fail = (s, m) => {
  throw new HttpError(s, m);
};
const string = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max;
const money = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 10000000;
const now = () => new Date().toISOString();
const fields = (o, keys) => {
  if (
    !o ||
    typeof o !== "object" ||
    Array.isArray(o) ||
    Object.keys(o).some((k) => !keys.includes(k))
  )
    fail(400, "入力項目が不正です。");
};
export function validateRequest(body, products = catalog) {
  fields(body, [
    "channel",
    "customer",
    "items",
    "note",
    "requestKey",
    "accessToken",
    "paymentPreference",
  ]);
  if (
    !["retail", "wholesale"].includes(body.channel) ||
    !["card", "invoice"].includes(body.paymentPreference) ||
    (body.channel === "retail" && body.paymentPreference === "invoice")
  )
    fail(400, "取引区分が不正です。");
  if (
    !/^[a-f0-9-]{36}$/.test(body.requestKey) ||
    !/^[a-f0-9]{64}$/.test(body.accessToken)
  )
    fail(400, "受付情報を再作成してください。");
  const c = body.customer;
  fields(c, ["name", "company", "email", "phone", "postal", "address"]);
  if (
    !string(c.name, 1, 100) ||
    !string(c.email, 3, 254) ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email) ||
    !string(c.phone, 8, 30) ||
    !string(c.postal, 7, 8) ||
    !string(c.address, 5, 500) ||
    !string(c.company ?? "", 0, 200) ||
    (body.channel === "wholesale" && !string(c.company, 1, 200))
  )
    fail(400, "お名前・連絡先・配送先を確認してください。");
  if (
    !Array.isArray(body.items) ||
    !body.items.length ||
    body.items.length > products.length
  )
    fail(400, "商品を選択してください。");
  const ids = new Set();
  const items = body.items.map((i) => {
    fields(i, ["id", "quantity"]);
    const p = products.find((p) => p.id === i.id);
    if (
      !p ||
      p.available === false ||
      (body.channel === "wholesale" &&
        i.quantity < (p.wholesaleMinimum ?? 1)) ||
      ids.has(i.id) ||
      !Number.isInteger(i.quantity) ||
      i.quantity < 1 ||
      i.quantity > 1000
    )
      fail(400, "商品数量が不正です。");
    ids.add(i.id);
    return {
      id: p.id,
      name: p.name,
      quantity: i.quantity,
      unit: p.unit ?? "",
      suggestedPrice:
        (body.channel === "wholesale" ? p.wholesalePrice : p.retailPrice) ??
        null,
    };
  });
  if (!string(body.note ?? "", 0, 2000))
    fail(400, "備考は2000文字以内にしてください。");
  return {
    ...body,
    items,
    note: body.note ?? "",
    customer: { ...c, company: c.company ?? "" },
  };
}
export function validateQuote(body, order) {
  fields(body, [
    "id",
    "items",
    "shipping",
    "paymentMethod",
    "customerRef",
    "invoiceMonth",
    "terms",
  ]);
  if (
    !Array.isArray(body.items) ||
    !body.items.length ||
    body.items.length > 20 ||
    !money(body.shipping) ||
    !string(body.terms, 1, 2000)
  )
    fail(400, "数量・税込価格・送料・取引条件を確認してください。");
  if (
    !["card", "invoice"].includes(body.paymentMethod) ||
    (body.paymentMethod === "invoice" && order.channel !== "wholesale")
  )
    fail(400, "掛け払いは卸取引のみ対応します。");
  const ids = new Set();
  const items = body.items.map((i) => {
    fields(i, ["id", "name", "quantity", "unitPrice", "unit"]);
    if (
      !string(i.id, 1, 80) ||
      ids.has(i.id) ||
      !string(i.name, 1, 200) ||
      !string(i.unit, 1, 80) ||
      !Number.isInteger(i.quantity) ||
      i.quantity < 1 ||
      i.quantity > 1000 ||
      !money(i.unitPrice)
    )
      fail(400, "見積明細が不正です。");
    ids.add(i.id);
    return i;
  });
  const amount = items.reduce(
    (sum, i) => sum + i.unitPrice * i.quantity,
    body.shipping,
  );
  if (!money(amount) || amount < 1) fail(400, "合計額が不正です。");
  if (
    body.paymentMethod === "invoice" &&
    (!/^[a-zA-Z0-9_-]{1,80}$/.test(body.customerRef ?? "") ||
      !/^\d{4}-(0[1-9]|1[0-2])$/.test(body.invoiceMonth ?? ""))
  )
    fail(400, "取引先コードと請求月が必要です。");
  return {
    items,
    shipping: body.shipping,
    paymentMethod: body.paymentMethod,
    customerRef: body.customerRef ?? "",
    invoiceMonth: body.invoiceMonth ?? "",
    terms: body.terms,
    amount,
  };
}
export function createService({ db, pay, config }) {
  async function get(id, executor = db) {
    const r = await executor.query("SELECT * FROM orders WHERE id=$1", [id]);
    if (!r.rows[0]) fail(404, "注文が見つかりません。");
    return r.rows[0];
  }
  async function authorized(id, token, executor = db) {
    const o = await get(id, executor);
    if (!equal(o.access_hash, hash(token ?? "")))
      fail(404, "注文が見つかりません。");
    return o;
  }
  const view = (o) => ({
    id: o.id,
    channel: o.channel,
    status: o.status,
    items: JSON.parse(o.items_json).map(({ suggestedPrice, ...item }) => item),
    quote: o.quote_json ? JSON.parse(o.quote_json) : null,
    amount: o.amount,
    tracking: o.tracking,
    revision: o.revision,
    createdAt: o.created_at,
  });
  async function reconcile(flow) {
    if (!flow || !/^pfw_[a-zA-Z0-9]+$/.test(flow.id ?? ""))
      fail(502, "決済状態を確認できません。");
    const found = await db.query("SELECT * FROM orders WHERE flow_id=$1", [
      flow.id,
    ]);
    const o = found.rows[0];
    if (!o) return;
    if (
      flow.amount !== o.amount ||
      flow.currency !== "jpy" ||
      flow.livemode !== config.live
    )
      fail(409, "決済情報の照合に失敗しました。");
    if (flow.status === "succeeded")
      await db.query(
        "UPDATE orders SET status='paid',updated_at=$1 WHERE id=$2 AND status='payment_pending'",
        [now(), o.id],
      );
    if (flow.status === "canceled")
      await db.query(
        "UPDATE orders SET status='canceled',updated_at=$1 WHERE id=$2 AND status='payment_pending'",
        [now(), o.id],
      );
  }
  return {
    async submit(body) {
      if (!config.enabled)
        fail(503, "オンライン受付は準備中です。お問い合わせをご利用ください。");
      const requestHash = hash(JSON.stringify(body));
      if (typeof body?.requestKey === "string") {
        const existing = (
          await db.query("SELECT * FROM orders WHERE request_key=$1", [
            body.requestKey,
          ])
        ).rows[0];
        if (existing) {
          if (existing.request_hash !== requestHash)
            fail(409, "送信済みの受付内容と異なります。");
          return view(existing);
        }
      }
      const b = validateRequest(body, await listProducts(db));
      const id = randomUUID(),
        time = now();
      await db.query(
        "INSERT INTO orders (id,access_hash,request_key,request_hash,channel,customer_json,items_json,note,status,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'requested',$9,$10) ON CONFLICT(request_key) DO NOTHING",
        [
          id,
          hash(b.accessToken),
          b.requestKey,
          requestHash,
          b.channel,
          JSON.stringify(b.customer),
          JSON.stringify(b.items),
          `${b.paymentPreference === "invoice" ? "月締め・銀行振込希望" : "カード決済希望"}\n${b.note}`,
          time,
          time,
        ],
      );
      const o = (
        await db.query("SELECT * FROM orders WHERE request_key=$1", [
          b.requestKey,
        ])
      ).rows[0];
      if (o.request_hash !== requestHash)
        fail(409, "送信済みの受付内容と異なります。");
      return view(o);
    },
    async order(id, token) {
      const o = await authorized(id, token);
      if (o.flow_id && o.status === "payment_pending") {
        await reconcile(await pay("GET", `payment_flows/${o.flow_id}`));
        return view(await get(id));
      }
      return view(o);
    },
    async list() {
      return (
        await db.query(
          "SELECT * FROM orders ORDER BY created_at DESC LIMIT 200",
        )
      ).rows.map((o) => ({
        ...view(o),
        items: JSON.parse(o.items_json),
        customer: JSON.parse(o.customer_json),
        note: o.note,
        flowId: o.flow_id,
      }));
    },
    async quote(body) {
      return db.transaction(async (tx) => {
        const o = await get(body.id, tx);
        if (!["requested", "quoted"].includes(o.status) || o.flow_id)
          fail(409, "決済開始済み・承認済みの注文は変更できません。");
        const q = validateQuote(body, o);
        if (
          q.paymentMethod === "invoice" &&
          (
            await tx.query(
              "SELECT id FROM invoices WHERE customer_ref=$1 AND month=$2",
              [q.customerRef, q.invoiceMonth],
            )
          ).rows.length
        )
          fail(409, "この請求月は締め処理済みです。");
        const r = await tx.query(
          "UPDATE orders SET quote_json=$1,amount=$2,status='quoted',revision=revision+1,updated_at=$3 WHERE id=$4 AND revision=$5 AND status IN ('requested','quoted') RETURNING id",
          [JSON.stringify(q), q.amount, now(), o.id, o.revision],
        );
        if (!r.rows.length)
          fail(409, "注文が更新されました。再読み込みしてください。");
        return view(await get(o.id, tx));
      });
    },
    async pay(id, token, revision) {
      if (!config.paymentsEnabled) fail(503, "カード決済は準備中です。");
      let o = await authorized(id, token);
      if (o.revision !== revision)
        fail(409, "見積りが更新されました。最新の内容を確認してください。");
      const q = o.quote_json && JSON.parse(o.quote_json);
      if (
        !q ||
        q.paymentMethod !== "card" ||
        !["quoted", "payment_pending"].includes(o.status)
      )
        fail(409, "この注文は決済を開始できません。");
      if (o.status === "quoted") {
        const r = await db.query(
          "UPDATE orders SET status='payment_pending',payment_started_at=$1,updated_at=$1 WHERE id=$2 AND status='quoted' AND revision=$3 RETURNING id",
          [now(), id, o.revision],
        );
        if (!r.rows.length)
          fail(409, "注文が更新されました。再読み込みしてください。");
        o = await get(id);
      }
      // After PAY.JP's minimum 24h idempotency window, never create another flow blindly.
      if (
        !o.flow_id &&
        Date.now() - Date.parse(o.payment_started_at) > 23 * 3600000
      )
        fail(409, "農園側で決済状況を確認します。お問い合わせください。");
      const flow = o.flow_id
        ? await pay("GET", `payment_flows/${o.flow_id}`)
        : await pay(
            "POST",
            "payment_flows",
            {
              amount: o.amount,
              currency: "jpy",
              payment_method_types: ["card"],
              metadata: { order_id: id },
            },
            `order-${id}`,
          );
      if (
        !/^pfw_[a-zA-Z0-9]+$/.test(flow.id ?? "") ||
        typeof flow.client_secret !== "string" ||
        flow.amount !== o.amount ||
        flow.currency !== "jpy" ||
        flow.livemode !== config.live
      )
        fail(502, "決済接続の確認が必要です。");
      await db.query(
        "UPDATE orders SET flow_id=$1 WHERE id=$2 AND (flow_id IS NULL OR flow_id=$1)",
        [flow.id, id],
      );
      await reconcile(flow);
      if (flow.status === "succeeded") return { paid: true };
      if (flow.status === "canceled") fail(409, "決済はキャンセルされました。");
      return { publicKey: config.publicKey, clientSecret: flow.client_secret };
    },
    async acceptInvoice(id, token, revision) {
      return db.transaction(async (tx) => {
        const o = await authorized(id, token, tx);
        if (o.revision !== revision)
          fail(409, "見積りが更新されました。最新の内容を確認してください。");
        const q = o.quote_json && JSON.parse(o.quote_json);
        if (o.status === "invoice_due") return view(o);
        if (o.status !== "quoted" || q?.paymentMethod !== "invoice")
          fail(409, "承認可能な請求がありません。");
        if (
          (
            await tx.query(
              "SELECT id FROM invoices WHERE customer_ref=$1 AND month=$2",
              [q.customerRef, q.invoiceMonth],
            )
          ).rows.length
        )
          fail(409, "締め処理済みです。農園へご連絡ください。");
        await tx.query(
          "UPDATE orders SET status='invoice_due',updated_at=$1 WHERE id=$2 AND status='quoted'",
          [now(), id],
        );
        return view(await get(id, tx));
      });
    },
    async ship(body) {
      fields(body, ["id", "tracking"]);
      if (!string(body.tracking, 1, 200))
        fail(400, "配送会社・追跡番号または納品記録を入力してください。");
      const r = await db.query(
        "UPDATE orders SET tracking=$1,updated_at=$2 WHERE id=$3 AND status IN ('paid','invoice_due') RETURNING id",
        [body.tracking, now(), body.id],
      );
      if (!r.rows.length) fail(409, "未決済・未承認の注文は出荷できません。");
      return view(await get(body.id));
    },
    async cancel(id) {
      const r = await db.query(
        "UPDATE orders SET status='canceled',updated_at=$1 WHERE id=$2 AND status IN ('requested','quoted') RETURNING id",
        [now(), id],
      );
      if (!r.rows.length)
        fail(409, "決済開始後・掛け払い承認後は取消処理の確認が必要です。");
      return view(await get(id));
    },
    async webhook(body, token) {
      if (!config.webhookToken || !equal(config.webhookToken, token))
        fail(401, "認証に失敗しました。");
      if (!/^evt_[a-zA-Z0-9]+$/.test(body?.id ?? ""))
        fail(400, "イベントが不正です。");
      if (
        (await db.query("SELECT id FROM webhook_events WHERE id=$1", [body.id]))
          .rows.length
      )
        return { received: true };
      const event = await pay("GET", `events/${body.id}`);
      if (event.id !== body.id || event.livemode !== config.live)
        fail(409, "イベント環境が異なります。");
      if (event.type?.startsWith("payment_flow.")) {
        if (!/^pfw_[a-zA-Z0-9]+$/.test(event.data?.id ?? ""))
          fail(400, "決済IDが不正です。");
        await reconcile(await pay("GET", `payment_flows/${event.data.id}`));
      }
      if (event.type?.startsWith("refund.")) {
        const flowId = event.data?.payment_flow;
        if (!/^pfw_[a-zA-Z0-9]+$/.test(flowId ?? ""))
          fail(502, "返金対象の確認が必要です。");
        await db.query(
          "UPDATE orders SET status='payment_review',updated_at=$1 WHERE flow_id=$2 AND status IN ('paid','payment_pending')",
          [now(), flowId],
        );
      }
      await db.query(
        "INSERT INTO webhook_events(id,created_at) VALUES($1,$2) ON CONFLICT(id) DO NOTHING",
        [body.id, now()],
      );
      return { received: true };
    },
    async invoices() {
      const inv = (
        await db.query("SELECT * FROM invoices ORDER BY month DESC LIMIT 200")
      ).rows;
      for (const i of inv)
        i.orderIds = (
          await db.query(
            "SELECT order_id FROM invoice_orders WHERE invoice_id=$1",
            [i.id],
          )
        ).rows.map((r) => r.order_id);
      return inv;
    },
    async closeMonth(body) {
      fields(body, ["customerRef", "month"]);
      if (
        !/^[a-zA-Z0-9_-]{1,80}$/.test(body.customerRef ?? "") ||
        !/^\d{4}-(0[1-9]|1[0-2])$/.test(body.month ?? "")
      )
        fail(400, "取引先コードと請求月を入力してください。");
      return db.transaction(async (tx) => {
        const existing = (
          await tx.query(
            "SELECT * FROM invoices WHERE customer_ref=$1 AND month=$2",
            [body.customerRef, body.month],
          )
        ).rows[0];
        if (existing) return existing;
        const orders = (
          await tx.query("SELECT * FROM orders WHERE status='invoice_due'")
        ).rows.filter((o) => {
          const q = JSON.parse(o.quote_json);
          return (
            q.customerRef === body.customerRef && q.invoiceMonth === body.month
          );
        });
        if (!orders.length || orders.some((o) => !o.tracking))
          fail(409, "対象注文がないか、未出荷の注文があります。");
        const id = randomUUID(),
          amount = orders.reduce((s, o) => s + o.amount, 0);
        await tx.query(
          "INSERT INTO invoices(id,customer_ref,month,amount,status,created_at) VALUES($1,$2,$3,$4,'unpaid',$5)",
          [id, body.customerRef, body.month, amount, now()],
        );
        for (const o of orders)
          await tx.query(
            "INSERT INTO invoice_orders(order_id,invoice_id) VALUES($1,$2)",
            [o.id, id],
          );
        return { id, amount, status: "unpaid" };
      });
    },
    async settleInvoice(id) {
      return db.transaction(async (tx) => {
        const invoice = (
          await tx.query("SELECT * FROM invoices WHERE id=$1", [id])
        ).rows[0];
        if (!invoice) fail(404, "請求が見つかりません。");
        await tx.query(
          "UPDATE invoices SET status='paid',paid_at=$1 WHERE id=$2 AND status='unpaid'",
          [now(), id],
        );
        await tx.query(
          "UPDATE orders SET status='paid',updated_at=$1 WHERE id IN (SELECT order_id FROM invoice_orders WHERE invoice_id=$2) AND status='invoice_due'",
          [now(), id],
        );
        return { settled: true };
      });
    },
  };
}
export function session(secret, expires) {
  return `${expires}.${createHmac("sha256", secret).update(String(expires)).digest("hex")}`;
}
export function validSession(value, secret) {
  if (!secret || !value) return false;
  const expiry = Number(value.split(".")[0]);
  return (
    Number.isSafeInteger(expiry) &&
    expiry > Date.now() &&
    equal(value, session(secret, expiry))
  );
}
