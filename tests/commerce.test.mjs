import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { sqliteAdapter, migrate } from "../server/db.mjs";
import { createService, session, validSession } from "../server/core.mjs";
import { handle } from "../server/http.mjs";
async function fixture() {
  const db = sqliteAdapter(new DatabaseSync(":memory:"));
  await migrate(db);
  let creates = 0;
  const flows = new Map(),
    keys = new Map(),
    events = new Map();
  const pay = async (method, path, body, key) => {
    if (method === "POST") {
      creates++;
      if (keys.has(key)) return keys.get(key);
      const f = {
        id: `pfw_${creates}`,
        client_secret: "test-client-secret",
        amount: body.amount,
        currency: "jpy",
        livemode: false,
        status: "requires_payment_method",
      };
      flows.set(f.id, f);
      keys.set(key, f);
      return f;
    }
    if (path.startsWith("events/")) return events.get(path.split("/")[1]);
    return flows.get(path.split("/")[1]);
  };
  const config = {
    enabled: true,
    paymentsEnabled: true,
    live: false,
    publicKey: "pk_test_fake",
    webhookToken: "whook_test",
  };
  return {
    db,
    pay,
    config,
    flows,
    events,
    service: createService({ db, pay, config }),
  };
}
const request = (channel = "retail") => ({
  channel,
  paymentPreference: channel === "retail" ? "card" : "invoice",
  requestKey: randomUUID(),
  accessToken: "a".repeat(64),
  customer: {
    name: "テスト顧客",
    company: channel === "wholesale" ? "テスト店舗" : "",
    email: "test@example.com",
    phone: "09000000000",
    postal: "950-0000",
    address: "新潟県新潟市西区テスト1",
  },
  items: [{ id: "lettuce", quantity: 2 }],
  note: "",
});
const quote = (id, method = "card") => ({
  id,
  items: [
    {
      id: "lettuce",
      name: "テスト商品",
      quantity: 2,
      unit: "テスト規格",
      unitPrice: 600,
    },
  ],
  shipping: 500,
  paymentMethod: method,
  customerRef: method === "invoice" ? "shop-1" : "",
  invoiceMonth: method === "invoice" ? "2026-11" : "",
  terms: "テスト専用の取引条件です。",
});
async function quoted(f, method = "card") {
  const b = request(method === "card" ? "retail" : "wholesale");
  const o = await f.service.submit(b);
  const q = await f.service.quote(quote(o.id, method));
  return { b, o: q };
}
test("request retries produce one order and reject changed content", async () => {
  const { service, db } = await fixture();
  const b = request();
  const a = await service.submit(b);
  assert.equal((await service.submit(b)).id, a.id);
  await assert.rejects(service.submit({ ...b, note: "changed" }), {
    status: 409,
  });
  assert.equal((await db.query("SELECT * FROM orders")).rows.length, 1);
});
test("rejects client prices and card fields instead of persisting them", async () => {
  const { service } = await fixture();
  await assert.rejects(service.submit({ ...request(), amount: 1 }), {
    status: 400,
  });
  const b = request();
  b.customer.cardNumber = "test";
  await assert.rejects(service.submit(b), { status: 400 });
});
test("rejects unknown items, invalid quantities and retail invoice requests", async () => {
  const { service } = await fixture();
  for (const items of [
    [{ id: "unknown", quantity: 1 }],
    [{ id: "lettuce", quantity: -1 }],
    [{ id: "lettuce", quantity: 1.5 }],
  ])
    await assert.rejects(service.submit({ ...request(), items }), {
      status: 400,
    });
  await assert.rejects(
    service.submit({ ...request(), paymentPreference: "invoice" }),
    { status: 400 },
  );
});
test("private order cannot be read with another capability", async () => {
  const f = await fixture();
  const { o } = await quoted(f);
  await assert.rejects(f.service.order(o.id, "b".repeat(64)), { status: 404 });
});
test("quote is server priced and old revision cannot be accepted", async () => {
  const f = await fixture();
  const { o, b } = await quoted(f);
  assert.equal(o.amount, 1700);
  const q = await f.service.quote({ ...quote(o.id), shipping: 700 });
  assert.equal(q.amount, 1900);
  await assert.rejects(f.service.pay(o.id, b.accessToken, o.revision), {
    status: 409,
  });
});
test("payment retries reuse one flow and lock quote edits", async () => {
  const f = await fixture();
  const { o, b } = await quoted(f);
  const a = await f.service.pay(o.id, b.accessToken, o.revision);
  const z = await f.service.pay(o.id, b.accessToken, o.revision);
  assert.equal(a.clientSecret, z.clientSecret);
  assert.equal(f.flows.size, 1);
  await assert.rejects(f.service.quote(quote(o.id)), { status: 409 });
  await assert.rejects(f.service.cancel(o.id), { status: 409 });
});
test("network failure after provider creation recovers with persisted idempotency key", async () => {
  const f = await fixture();
  let fail = true;
  const service = createService({
    ...f,
    pay: async (...args) => {
      const result = await f.pay(...args);
      if (args[0] === "POST" && fail) {
        fail = false;
        throw new Error("timeout");
      }
      return result;
    },
  });
  const b = request();
  const o = await service.submit(b);
  const q = await service.quote(quote(o.id));
  await assert.rejects(service.pay(o.id, b.accessToken, q.revision));
  await service.pay(o.id, b.accessToken, q.revision);
  assert.equal(f.flows.size, 1);
});
test("ambiguous payment older than idempotency window is blocked", async () => {
  const f = await fixture();
  const { o, b } = await quoted(f);
  await f.db.query(
    "UPDATE orders SET status='payment_pending',payment_started_at=$1 WHERE id=$2",
    [new Date(Date.now() - 25 * 3600000).toISOString(), o.id],
  );
  await assert.rejects(f.service.pay(o.id, b.accessToken, o.revision), {
    status: 409,
  });
  assert.equal(f.flows.size, 0);
});
test("authenticated webhook re-fetches truth and duplicate delivery is harmless", async () => {
  const f = await fixture();
  const { o, b } = await quoted(f);
  await f.service.pay(o.id, b.accessToken, o.revision);
  const flow = [...f.flows.values()][0];
  flow.status = "succeeded";
  f.events.set("evt_1", {
    id: "evt_1",
    type: "payment_flow.succeeded",
    livemode: false,
    data: { id: flow.id },
  });
  await assert.rejects(f.service.webhook({ id: "evt_1" }, "wrong"), {
    status: 401,
  });
  await f.service.webhook({ id: "evt_1", data: { amount: 1 } }, "whook_test");
  await f.service.webhook({ id: "evt_1" }, "whook_test");
  assert.equal((await f.service.order(o.id, b.accessToken)).status, "paid");
  assert.equal(
    (await f.db.query("SELECT * FROM webhook_events")).rows.length,
    1,
  );
});
test("amount mismatch never becomes paid", async () => {
  const f = await fixture();
  const { o, b } = await quoted(f);
  await f.service.pay(o.id, b.accessToken, o.revision);
  const flow = [...f.flows.values()][0];
  flow.status = "succeeded";
  flow.amount = 1;
  await assert.rejects(f.service.order(o.id, b.accessToken), { status: 409 });
  assert.equal(
    (await f.db.query("SELECT status FROM orders WHERE id=$1", [o.id])).rows[0]
      .status,
    "payment_pending",
  );
});
test("invoice requires customer acceptance, shipment, and tracks settlement once", async () => {
  const f = await fixture();
  const { o, b } = await quoted(f, "invoice");
  await assert.rejects(f.service.ship({ id: o.id, tracking: "直接納品" }), {
    status: 409,
  });
  const accepted = await f.service.acceptInvoice(
    o.id,
    b.accessToken,
    o.revision,
  );
  assert.equal(accepted.status, "invoice_due");
  await assert.rejects(
    f.service.closeMonth({ customerRef: "shop-1", month: "2026-11" }),
    { status: 409 },
  );
  await f.service.ship({ id: o.id, tracking: "2026-11-29直接納品" });
  const invoice = await f.service.closeMonth({
    customerRef: "shop-1",
    month: "2026-11",
  });
  assert.equal(invoice.amount, 1700);
  assert.equal(
    (await f.service.closeMonth({ customerRef: "shop-1", month: "2026-11" }))
      .id,
    invoice.id,
  );
  await f.service.settleInvoice(invoice.id);
  await f.service.settleInvoice(invoice.id);
  assert.equal((await f.service.order(o.id, b.accessToken)).status, "paid");
});
test("closed invoice month cannot receive a late acceptance", async () => {
  const f = await fixture();
  const first = await quoted(f, "invoice"),
    late = await quoted(f, "invoice");
  await f.service.acceptInvoice(
    first.o.id,
    first.b.accessToken,
    first.o.revision,
  );
  await f.service.ship({ id: first.o.id, tracking: "納品済み" });
  await f.service.closeMonth({ customerRef: "shop-1", month: "2026-11" });
  await assert.rejects(
    f.service.acceptInvoice(late.o.id, late.b.accessToken, late.o.revision),
    { status: 409 },
  );
});
test("API blocks cross-origin writes and unauthenticated admin access", async () => {
  const f = await fixture();
  process.env.APP_ORIGIN = "https://farm.example";
  let r = await handle(
    new Request("https://farm.example/api/commerce?action=submit", {
      method: "POST",
      headers: {
        origin: "https://evil.example",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(request()),
    }),
    f,
  );
  assert.equal(r.status, 403);
  r = await handle(
    new Request("https://farm.example/api/commerce?action=orders"),
    f,
  );
  assert.equal(r.status, 401);
});
test("sessions expire and reject tampering; default configuration rejects orders", async () => {
  const secret = "s".repeat(32);
  assert(validSession(session(secret, Date.now() + 10000), secret));
  assert(!validSession(session(secret, Date.now() - 10000), secret));
  assert(!validSession(session(secret, Date.now() + 10000) + "a", secret));
  const f = await fixture();
  const service = createService({
    ...f,
    config: { ...f.config, enabled: false },
  });
  await assert.rejects(service.submit(request()), { status: 503 });
});
test("refund events stop shipping and late success cannot undo review", async () => {
  const f = await fixture();
  const { o, b } = await quoted(f);
  await f.service.pay(o.id, b.accessToken, o.revision);
  const flow = [...f.flows.values()][0];
  flow.status = "succeeded";
  await f.service.order(o.id, b.accessToken);
  f.events.set("evt_refund", {
    id: "evt_refund",
    type: "refund.created",
    livemode: false,
    data: { payment_flow: flow.id },
  });
  await f.service.webhook({ id: "evt_refund" }, "whook_test");
  f.events.set("evt_late", {
    id: "evt_late",
    type: "payment_flow.succeeded",
    livemode: false,
    data: { id: flow.id },
  });
  await f.service.webhook({ id: "evt_late" }, "whook_test");
  assert.equal(
    (await f.service.order(o.id, b.accessToken)).status,
    "payment_review",
  );
  await assert.rejects(f.service.ship({ id: o.id, tracking: "発送" }), {
    status: 409,
  });
});
