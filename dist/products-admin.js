import { $, api, node, message, yen } from "./commerce-client.js";
let products = [],
  selected = null,
  dirty = false;
const editor = $("#editor");
const price = (v) => (v === "" ? null : Number(v));
const setDirty = (value = true) => {
  dirty = value;
  $("#dirty-state").textContent = value ? "未保存の変更があります" : selected ? "保存済み" : "新規・未保存";
};
const canLeave = () => !dirty || confirm("未保存の変更を破棄しますか？");
window.addEventListener("beforeunload", (e) => {
  if (dirty) {
    e.preventDefault();
    e.returnValue = "";
  }
});
editor.addEventListener("input", () => setDirty());
editor.addEventListener("change", () => setDirty());
async function load() {
  products = await api("products");
  $("#workspace").hidden = false;
  $("#login").hidden = true;
  renderList();
}
function renderList() {
  const query = $("#search").value.toLowerCase(),
    filter = $("#filter").value;
  const visible = products.filter(
    (p) =>
      (p.name + " " + p.category).toLowerCase().includes(query) &&
      (filter === "all" ||
        (filter === "available" && p.available) ||
        (filter === "seasonal" && p.scheduleMode === "seasonal") ||
        (filter === "unpriced" && p.baseRetailPrice === null) ||
        (filter === "hidden" && !p.active)),
  );
  $("#count").textContent = `${visible.length} / ${products.length} 商品`;
  $("#product-list").replaceChildren();
  for (const p of visible) {
    const b = node("button", undefined, "product-choice");
    b.type = "button";
    b.setAttribute("aria-pressed", String(selected?.id === p.id));
    b.append(
      node("strong", p.name),
      node("small", p.status),
      node(
        "small",
        p.retailPrice === null
          ? "一般価格：未設定"
          : `一般 ${yen(p.retailPrice)}${p.unit ? " / " + p.unit : ""}`,
      ),
    );
    b.addEventListener("click", () => {
      if (canLeave()) openProduct(p);
    });
    $("#product-list").append(b);
  }
  if (!visible.length)
    $("#product-list").append(node("p", "該当する商品がありません。"));
}
function openProduct(p = null) {
  selected = p;
  editor.reset();
  editor.hidden = false;
  $("#empty-editor").hidden = true;
  $("#editor-title").textContent = p ? "商品設定" : "新しい商品";
  $("#current-status").textContent = p
    ? `${p.status} · 最終更新 ${new Date(p.updatedAt).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })}`
    : "非公開で下書きを作成できます。";
  for (const k of ["name", "category", "unit", "note"])
    editor.elements[k].value = p?.[k] ?? "";
  editor.elements.active.checked = p?.active ?? false;
  editor.elements.scheduleMode.value = p?.scheduleMode ?? "inquiry";
  editor.elements.retailPrice.value = p?.baseRetailPrice ?? "";
  editor.elements.wholesalePrice.value = p?.baseWholesalePrice ?? "";
  editor.elements.wholesaleMinimum.value = p?.wholesaleMinimum ?? 1;
  const images = new Map([
    ["", "写真未選択（共通イメージ）"],
    ...products.filter((x) => x.image).map((x) => [x.image, x.name]),
  ]);
  $("#image-select").replaceChildren();
  for (const [value, label] of images) {
    const opt = node("option", label);
    opt.value = value;
    $("#image-select").append(opt);
  }
  editor.elements.image.value = p?.image ?? "";
  $("#periods").replaceChildren();
  for (const period of p?.periods ?? []) addPeriod(period);
  togglePeriods();
  setDirty(false);
  renderList();
}
function togglePeriods() {
  $("#season-settings").hidden =
    editor.elements.scheduleMode.value !== "seasonal";
  for (const input of $("#periods").querySelectorAll("input"))
    input.disabled = $("#season-settings").hidden;
}
$("#schedule-mode").addEventListener("change", togglePeriods);
function nextYear(value) {
  if (!value) return "";
  const d = new Date(value + "T00:00:00Z");
  const month = d.getUTCMonth();
  d.setUTCFullYear(d.getUTCFullYear() + 1);
  if (d.getUTCMonth() !== month) d.setUTCDate(0);
  return d.toISOString().slice(0, 10);
}
function periodData(row) {
  const get = (k) => row.querySelector(`[data-field="${k}"]`).value;
  return {
    label: get("label"),
    start: get("start"),
    end: get("end"),
    retailPrice: price(get("retailPrice")),
    wholesalePrice: price(get("wholesalePrice")),
  };
}
function addPeriod(p = {}) {
  const row = node("div", undefined, "period"),
    grid = node("div", undefined, "form-grid");
  for (const [key, label, type] of [
    ["label", "期間名", "text"],
    ["start", "出荷開始日", "date"],
    ["end", "出荷終了日", "date"],
    ["retailPrice", "この期間の一般価格（税込円）", "number"],
    ["wholesalePrice", "この期間の卸価格（税込円）", "number"],
  ]) {
    const l = node("label", label),
      input = node("input");
    input.dataset.field = key;
    input.type = type;
    input.value = p[key] ?? "";
    input.required = ["label", "start", "end"].includes(key);
    if (type === "number") {
      input.min = 1;
      input.max = 10000000;
      input.step = 1;
      input.placeholder = "基本価格を使う";
    }
    if (type === "text") input.maxLength = 80;
    if (type === "date") {
      input.min = "2000-01-01";
      input.max = "2099-12-31";
    }
    l.append(input);
    grid.append(l);
  }
  const actions = node("div", undefined, "actions"),
    copy = node("button", "翌年へコピー", "secondary"),
    remove = node("button", "この期間を削除", "secondary");
  copy.type = remove.type = "button";
  copy.addEventListener("click", () => {
    const data = periodData(row);
    addPeriod({
      ...data,
      label: data.label + "（翌年）",
      start: nextYear(data.start),
      end: nextYear(data.end),
    });
    setDirty();
  });
  remove.addEventListener("click", () => {
    row.remove();
    setDirty();
  });
  actions.append(copy, remove);
  row.append(grid, actions);
  $("#periods").append(row);
  togglePeriods();
}
$("#add-period").addEventListener("click", () => {
  addPeriod();
  setDirty();
});
$("#new-product").addEventListener("click", () => {
  if (canLeave()) openProduct();
});
$("#search").addEventListener("input", renderList);
$("#filter").addEventListener("change", renderList);
editor.addEventListener("submit", async (e) => {
  e.preventDefault();
  $("#save").disabled = true;
  message("保存しています…");
  try {
    const f = editor.elements;
    const product = {
      name: f.name.value,
      category: f.category.value,
      unit: f.unit.value,
      image: f.image.value,
      note: f.note.value,
      active: f.active.checked,
      scheduleMode: f.scheduleMode.value,
      retailPrice: price(f.retailPrice.value),
      wholesalePrice: price(f.wholesalePrice.value),
      wholesaleMinimum: Number(f.wholesaleMinimum.value),
      periods: [...$("#periods").children].map(periodData),
    };
    const saved = await api("save-product", {
      body: {
        ...(selected ? { id: selected.id, revision: selected.revision } : {}),
        product,
      },
    });
    setDirty(false);
    await load();
    openProduct(saved);
    message("保存しました。商品一覧と新しい注文希望に反映されます。");
  } catch (err) {
    message(err.message, true);
  } finally {
    $("#save").disabled = false;
  }
});
$("#login").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await api("login", { body: { password: $("#password").value } });
    $("#password").value = "";
    await load();
    message("");
  } catch (err) {
    message(err.message, true);
  }
});
$("#reload").addEventListener("click", async () => {
  if (!canLeave()) return;
  try {
    const id = selected?.id;
    await load();
    if (id) openProduct(products.find((p) => p.id === id));
    else {
      editor.hidden = true;
      setDirty(false);
    }
    message("最新の設定を読み込みました。");
  } catch (err) {
    message(err.message, true);
  }
});
$("#logout").addEventListener("click", async () => {
  if (!canLeave()) return;
  try {
    await api("logout", { body: {} });
    setDirty(false);
    products = [];
    selected = null;
    editor.reset();
    $("#periods").replaceChildren();
    $("#product-list").replaceChildren();
    $("#workspace").hidden = true;
    $("#login").hidden = false;
    message("ログアウトしました。");
  } catch (err) {
    message(err.message, true);
  }
});
try {
  await load();
} catch {
  message("管理者としてログインしてください。");
}
