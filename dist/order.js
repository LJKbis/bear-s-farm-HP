import { $, api, node, message, yen, statuses } from "./commerce-client.js";
const fragment = new URLSearchParams(location.hash.slice(1));
const url = new URL(location.href);
const id = fragment.get("id") || url.searchParams.get("id");
let token = fragment.get("token");
if (token && id) sessionStorage.setItem(`bf-order-${id}`, token);
token ??= sessionStorage.getItem(`bf-order-${id}`);
// Remove provider client secrets and capability tokens from the visible URL after reading.
history.replaceState(
  null,
  "",
  `order.html${id ? "?id=" + encodeURIComponent(id) : ""}`,
);
let order, widgets;
async function refresh() {
  try {
    if (!id || !token)
      throw new Error("受付時に保存した注文確認リンクから開いてください。");
    order = await api("order", { id, token });
    render();
    message("");
  } catch (e) {
    message(e.message, true);
  }
}
function render() {
  const box = $("#details");
  box.hidden = false;
  box.replaceChildren(
    node("span", statuses[order.status] ?? order.status, "status"),
    node("p", `受付番号：${order.id}`),
  );
  if (!order.quote) {
    for (const i of order.items)
      box.append(node("p", `${i.name} × ${i.quantity}`));
    box.append(
      node(
        "p",
        "収穫状況・規格・金額を確認しています。お見積りができるまでお待ちください。",
      ),
    );
    return;
  }
  const q = order.quote;
  for (const i of q.items)
    box.append(
      node(
        "p",
        `${i.name}（${i.unit}） × ${i.quantity}　${yen(i.unitPrice * i.quantity)}`,
      ),
    );
  box.append(
    node("p", `送料（税込）：${yen(q.shipping)}`),
    node("p", `合計（税込）：${yen(order.amount)}`, "total"),
    node("h3", "お届け・お支払条件"),
    node("p", q.terms, "terms"),
  );
  if (order.tracking) box.append(node("p", `出荷・納品：${order.tracking}`));
  if (q.paymentMethod === "invoice")
    box.append(node("p", `月締め請求・銀行振込 / 請求月：${q.invoiceMonth}`));
  if (
    order.status === "quoted" ||
    (order.status === "payment_pending" && q.paymentMethod === "card")
  ) {
    const button = node(
      "button",
      q.paymentMethod === "invoice"
        ? "上記の金額・条件で注文を確定する"
        : "上記の金額・条件を確認して支払いへ",
    );
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        if (q.paymentMethod === "invoice") {
          await api("accept-invoice", {
            body: { id, revision: order.revision },
            token,
          });
          await refresh();
        } else await startPayment();
      } catch (e) {
        message(e.message, true);
      } finally {
        button.disabled = false;
      }
    });
    box.append(button);
  }
  if (order.status === "paid" || order.status === "canceled") {
    $("#payment").hidden = true;
    widgets = undefined;
  }
}
async function startPayment() {
  message("決済画面を準備しています…");
  const r = await api("pay", { body: { id, revision: order.revision }, token });
  if (r.paid) {
    await refresh();
    return;
  }
  if (!window.PayjpPayments)
    await new Promise((resolve, reject) => {
      const s = node("script");
      s.src = "https://js.pay.jp/payments.js";
      s.onload = resolve;
      s.onerror = () => reject(new Error("決済画面を読み込めませんでした。"));
      document.head.append(s);
    });
  $("#payment-form").replaceChildren();
  const payments = window.PayjpPayments(r.publicKey);
  widgets = payments.widgets({ clientSecret: r.clientSecret });
  const paymentForm = widgets.createForm("payment");
  paymentForm.on("ready", () => {
    $("#confirm").disabled = false;
  });
  paymentForm.mount("#payment-form");
  $("#payment").hidden = false;
  $("#payment").scrollIntoView({ behavior: "smooth" });
  message("");
}
$("#confirm").addEventListener("click", async () => {
  if (!widgets) return;
  $("#confirm").disabled = true;
  try {
    const result = await widgets.confirmPayment({
      return_url: `${location.origin}/order.html?id=${encodeURIComponent(id)}`,
    });
    if (result.error)
      throw new Error(result.error.message || "入力内容をご確認ください。");
  } catch (e) {
    message(e.message, true);
  } finally {
    $("#confirm").disabled = false;
  }
});
$("#refresh").addEventListener("click", refresh);
$("#copy").addEventListener("click", async () => {
  try {
    if (!id || !token) return;
    await navigator.clipboard.writeText(
      `${location.origin}/order.html#${new URLSearchParams({ id, token })}`,
    );
    message("確認用リンクをコピーしました。第三者には共有しないでください。");
  } catch {
    message(
      "クリップボードを利用できません。受付時のリンクをご利用ください。",
      true,
    );
  }
});
await refresh();
