import { randomUUID } from "node:crypto";
import { catalog } from "./catalog.mjs";
import { HttpError } from "./errors.mjs";
const fail = (message) => {
  throw new HttpError(400, message);
};
const text = (v, max, required = false) =>
  typeof v === "string" &&
  v.length <= max &&
  (!required || v.trim().length > 0);
const price = (v) =>
  v === null || (Number.isSafeInteger(v) && v > 0 && v <= 10000000);
export const japanDate = (date = new Date()) =>
  new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
export function validDate(value) {
  return (
    typeof value === "string" &&
    /^20\d{2}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(value + "T00:00:00Z")) &&
    new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value
  );
}
export function validateProduct(p) {
  if (
    !p ||
    !text(p.name, 200, true) ||
    !text(p.unit, 100) ||
    !text(p.category, 80) ||
    !text(p.note, 2000) ||
    !text(p.image, 200) ||
    (p.image !== "" &&
      !/^assets\/[a-zA-Z0-9_-]+\.(webp|png|jpg)$/.test(p.image))
  )
    fail("商品名・規格・画像を確認してください。");
  if (
    typeof p.active !== "boolean" ||
    !["inquiry", "year_round", "seasonal"].includes(p.scheduleMode) ||
    !price(p.retailPrice) ||
    !price(p.wholesalePrice) ||
    !Number.isInteger(p.wholesaleMinimum) ||
    p.wholesaleMinimum < 1 ||
    p.wholesaleMinimum > 1000
  )
    fail(
      "価格は1円以上の整数、卸の最小数量は1〜1000で入力してください。未定の価格は空欄にできます。",
    );
  if (
    !Array.isArray(p.periods) ||
    p.periods.length > 24 ||
    (p.scheduleMode === "seasonal" && !p.periods.length)
  )
    fail("季節出荷は少なくとも1件の期間を設定してください（最大24件）。");
  const periods = p.periods
    .map((s) => {
      if (
        !s ||
        !text(s.label, 80, true) ||
        !validDate(s.start) ||
        !validDate(s.end) ||
        s.start > s.end ||
        !price(s.retailPrice) ||
        !price(s.wholesalePrice)
      )
        fail(
          "出荷期間の日付・名称・価格を確認してください。終了日は開始日以降にしてください。",
        );
      return {
        label: s.label.trim(),
        start: s.start,
        end: s.end,
        retailPrice: s.retailPrice,
        wholesalePrice: s.wholesalePrice,
      };
    })
    .sort((a, b) => a.start.localeCompare(b.start));
  for (let i = 1; i < periods.length; i++)
    if (periods[i].start <= periods[i - 1].end)
      fail(
        "出荷期間が重複しています。開始日・終了日も含めて重ならないようにしてください。",
      );
  return {
    name: p.name.trim(),
    unit: p.unit.trim(),
    category: p.category.trim(),
    image: p.image,
    active: p.active,
    scheduleMode: p.scheduleMode,
    retailPrice: p.retailPrice,
    wholesalePrice: p.wholesalePrice,
    wholesaleMinimum: p.wholesaleMinimum,
    periods,
    note: p.note,
  };
}
export function availability(p, today = japanDate()) {
  const period = p.periods.find((s) => s.start <= today && today <= s.end);
  const next = p.periods.find((s) => s.start > today);
  const available =
    p.active && (p.scheduleMode !== "seasonal" || Boolean(period));
  const status = !p.active
    ? "非公開"
    : p.scheduleMode === "inquiry"
      ? "出荷時期は個別相談"
      : p.scheduleMode === "year_round"
        ? "通年出荷"
        : period
          ? "出荷期間中"
          : next
            ? "出荷開始前"
            : "今季の出荷終了";
  return {
    available,
    status,
    retailPrice:
      period && p.scheduleMode === "seasonal"
        ? (period.retailPrice ?? p.retailPrice)
        : p.retailPrice,
    wholesalePrice:
      period && p.scheduleMode === "seasonal"
        ? (period.wholesalePrice ?? p.wholesalePrice)
        : p.wholesalePrice,
    currentPeriod: period ?? null,
    nextPeriod: next ?? null,
  };
}
export async function seedProducts(db) {
  for (const p of catalog)
    await db.query(
      "INSERT INTO products(id,data_json,revision,updated_at) VALUES($1,$2,0,$3) ON CONFLICT(id) DO NOTHING",
      [
        p.id,
        JSON.stringify({
          ...p,
          unit: "",
          category: "野菜・ハーブ",
          active: true,
          scheduleMode: "inquiry",
          retailPrice: null,
          wholesalePrice: null,
          wholesaleMinimum: 1,
          periods: [],
          note: "",
        }),
        new Date().toISOString(),
      ],
    );
}
export async function listProducts(db, today = japanDate()) {
  return (await db.query("SELECT * FROM products ORDER BY id")).rows.map(
    (r) => {
      const p = {
        ...JSON.parse(r.data_json),
        id: r.id,
        revision: r.revision,
        updatedAt: r.updated_at,
      };
      return {
        ...p,
        ...availability(p, today),
        baseRetailPrice: p.retailPrice,
        baseWholesalePrice: p.wholesalePrice,
      };
    },
  );
}
// Explicit public projection: never expose wholesale prices, internal notes or revisions.
export async function publicProducts(db, today = japanDate()) {
  return (await listProducts(db, today))
    .filter((p) => p.active)
    .map((p) => ({
      id: p.id,
      name: p.name,
      unit: p.unit,
      category: p.category,
      wholesaleMinimum: p.wholesaleMinimum,
      image: p.image,
      available: p.available,
      status: p.status,
      retailPrice: p.retailPrice,
      periods: p.periods.map((s) => ({
        label: s.label,
        start: s.start,
        end: s.end,
      })),
      nextStart: p.nextPeriod?.start ?? null,
    }));
}
export async function saveProduct(db, body) {
  if (!body || typeof body !== "object") fail("商品設定が不正です。");
  const p = validateProduct(body.product);
  const id = body.id ?? `product-${randomUUID()}`;
  if (
    !/^[a-z0-9-]{1,80}$/.test(id) ||
    (body.id && (!Number.isInteger(body.revision) || body.revision < 0))
  )
    fail("商品IDまたは更新番号が不正です。");
  const time = new Date().toISOString();
  if (body.id) {
    const r = await db.query(
      "UPDATE products SET data_json=$1,revision=revision+1,updated_at=$2 WHERE id=$3 AND revision=$4 RETURNING id",
      [JSON.stringify(p), time, id, body.revision],
    );
    if (!r.rows.length)
      throw new HttpError(
        409,
        "別の画面で更新されています。入力内容を控えてから再読み込みしてください。",
      );
  } else
    await db.query(
      "INSERT INTO products(id,data_json,revision,updated_at) VALUES($1,$2,0,$3)",
      [id, JSON.stringify(p), time],
    );
  return (await listProducts(db)).find((p) => p.id === id);
}
