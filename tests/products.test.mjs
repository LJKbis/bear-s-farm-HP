import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { sqliteAdapter, migrate } from "../server/db.mjs";
import {
  availability,
  japanDate,
  listProducts,
  publicProducts,
  saveProduct,
  validateProduct,
} from "../server/products.mjs";
import { createService, session } from "../server/core.mjs";
import { handle } from "../server/http.mjs";
const product = () => ({
  name: "テスト野菜",
  category: "葉もの",
  unit: "1袋 150g",
  image: "",
  active: true,
  scheduleMode: "seasonal",
  retailPrice: 500,
  wholesalePrice: 350,
  wholesaleMinimum: 3,
  note: "農園内メモ",
  periods: [
    {
      label: "冬便",
      start: "2026-11-01",
      end: "2027-02-28",
      retailPrice: 600,
      wholesalePrice: null,
    },
  ],
});
async function fixture() {
  const db = sqliteAdapter(new DatabaseSync(":memory:"));
  await migrate(db);
  return db;
}
test("Japan date and inclusive shipping boundary across calendar years", () => {
  assert.equal(japanDate(new Date("2026-10-31T15:00:00Z")), "2026-11-01");
  const p = product();
  assert.equal(availability(p, "2026-10-31").available, false);
  for (const date of ["2026-11-01", "2027-01-01", "2027-02-28"])
    assert.equal(availability(p, date).available, true);
  assert.equal(availability(p, "2027-03-01").available, false);
  assert.equal(availability(p, "2026-11-01").retailPrice, 600);
  assert.equal(availability(p, "2026-11-01").wholesalePrice, 350);
});
test("invalid calendar dates, overlap and noninteger prices are rejected", () => {
  for (const patch of [
    { retailPrice: -1 },
    { wholesalePrice: 2.5 },
    { retailPrice: 0 },
    { periods: [{ ...product().periods[0], end: "2027-02-30" }] },
    {
      periods: [
        ...product().periods,
        {
          label: "春便",
          start: "2027-02-28",
          end: "2027-04-01",
          retailPrice: null,
          wholesalePrice: null,
        },
      ],
    },
  ])
    assert.throws(() => validateProduct({ ...product(), ...patch }), {
      status: 400,
    });
});
test("database persists configuration and rejects stale concurrent edits", async () => {
  const db = await fixture();
  const saved = await saveProduct(db, { product: product() });
  assert.equal(
    (await listProducts(db)).find((p) => p.id === saved.id).baseRetailPrice,
    500,
  );
  await saveProduct(db, {
    id: saved.id,
    revision: saved.revision,
    product: { ...product(), retailPrice: 700 },
  });
  await assert.rejects(
    saveProduct(db, {
      id: saved.id,
      revision: saved.revision,
      product: product(),
    }),
    { status: 409 },
  );
  await migrate(db);
  assert.equal(
    (await listProducts(db)).find((p) => p.id === saved.id).baseRetailPrice,
    700,
  );
});
test("public catalogue omits wholesale prices and internal notes including seasonal overrides", async () => {
  const db = await fixture();
  const p = await saveProduct(db, { product: product() });
  const publicData = (await publicProducts(db, "2026-11-01")).find(
    (x) => x.id === p.id,
  );
  assert.equal(publicData.retailPrice, 600);
  assert(!JSON.stringify(publicData).includes("wholesalePrice"));
  assert(!("note" in publicData));
  await saveProduct(db, {
    id: p.id,
    revision: p.revision,
    product: { ...product(), active: false },
  });
  assert(!(await publicProducts(db)).some((x) => x.id === p.id));
});
test("product writes require admin session and same-origin request", async () => {
  const db = await fixture();
  process.env.APP_ORIGIN = "http://localhost:4173";
  process.env.SESSION_SECRET = "test-product-session-secret-32-chars";
  const url = "http://localhost:4173/api/commerce?action=save-product";
  const request = (origin, cookie) =>
    new Request(url, {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json",
        ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify({ product: product() }),
    });
  assert.equal(
    (await handle(request(process.env.APP_ORIGIN), { db })).status,
    401,
  );
  const cookie = `bf_admin=${session(process.env.SESSION_SECRET, Date.now() + 10000)}`;
  assert.equal(
    (await handle(request("https://other.example", cookie), { db })).status,
    403,
  );
  assert.equal(
    (await handle(request(process.env.APP_ORIGIN, cookie), { db })).status,
    200,
  );
});
test("seasonal/hidden products reject new orders; snapshots and idempotent retries survive settings changes", async () => {
  const db = await fixture();
  const p = await saveProduct(db, {
    product: { ...product(), scheduleMode: "year_round", periods: [] },
  });
  const service = createService({
    db,
    pay: () => {},
    config: { enabled: true },
  });
  const body = {
    channel: "wholesale",
    paymentPreference: "invoice",
    requestKey: randomUUID(),
    accessToken: "a".repeat(64),
    customer: {
      name: "テスト",
      company: "テスト店舗",
      email: "test@example.com",
      phone: "09000000000",
      postal: "9500000",
      address: "新潟県新潟市テスト",
    },
    items: [{ id: p.id, quantity: 3 }],
    note: "",
  };
  await assert.rejects(
    service.submit({ ...body, items: [{ id: p.id, quantity: 2 }] }),
    { status: 400 },
  );
  const order = await service.submit(body);
  assert(!("suggestedPrice" in order.items[0]));
  assert.equal((await service.list())[0].items[0].suggestedPrice, 350);
  await saveProduct(db, {
    id: p.id,
    revision: p.revision,
    product: { ...product(), active: false, wholesalePrice: 900 },
  });
  assert.equal((await service.submit(body)).id, order.id);
  assert.equal((await service.list())[0].items[0].suggestedPrice, 350);
  await assert.rejects(service.submit({ ...body, requestKey: randomUUID() }), {
    status: 400,
  });
});
