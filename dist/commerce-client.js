export const $ = (s) => document.querySelector(s);
export const yen = (n) =>
  new Intl.NumberFormat("ja-JP", { style: "currency", currency: "JPY" }).format(
    n,
  );
export const statuses = {
  requested: "内容確認中",
  quoted: "お見積りをご確認ください",
  payment_pending: "お支払い確認中",
  paid: "お支払い済み",
  invoice_due: "掛け払い承認済み",
  canceled: "キャンセル済み",
  payment_review: "返金・決済状況を確認中",
};
export function node(tag, text, cls) {
  const n = document.createElement(tag);
  if (text !== undefined) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}
export async function api(action, { body, token, id } = {}) {
  const q = new URLSearchParams({ action });
  if (id) q.set("id", id);
  const r = await fetch(`/api/commerce?${q}`, {
    method: body ? "POST" : "GET",
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || "接続できませんでした。");
  return data;
}
export function message(text, error = false) {
  $("#message").textContent = text;
  $("#message").classList.toggle("error", error);
}
