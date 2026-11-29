import { $, api, node, message, yen, statuses } from "./commerce-client.js";
let orders = [],
  selected;
async function load() {
  try {
    orders = await api("orders");
    const invoices = await api("invoices");
    $("#login").hidden = true;
    $("#admin").hidden = false;
    renderOrders();
    renderInvoices(invoices);
    message("");
  } catch (e) {
    message(e.message, true);
  }
}
async function run(fn) {
  try {
    await fn();
    await load();
  } catch (e) {
    message(e.message, true);
  }
}
function action(label, fn) {
  const b = node("button", label, "secondary");
  b.type = "button";
  b.addEventListener("click", async () => {
    b.disabled = true;
    try {
      await run(fn);
    } finally {
      b.disabled = false;
    }
  });
  return b;
}
function renderOrders() {
  $("#orders").replaceChildren();
  for (const o of orders) {
    const card = node("article", undefined, "panel order-card");
    card.append(
      node("span", statuses[o.status] ?? o.status, "status"),
      node(
        "h3",
        `${o.customer.company || o.customer.name} / ${o.channel === "wholesale" ? "卸" : "一般"}`,
      ),
      node("p", `受付：${o.createdAt}\n番号：${o.id}`, "muted"),
      node(
        "p",
        `${o.customer.name}\n${o.customer.email} / ${o.customer.phone}\n〒${o.customer.postal} ${o.customer.address}`,
      ),
    );
    for (const i of o.items)
      card.append(node("p", `${i.name} × ${i.quantity}`));
    card.append(node("p", o.note));
    if (o.quote)
      card.append(
        node(
          "p",
          `見積合計（税込）：${yen(o.amount)} / ${o.quote.paymentMethod === "invoice" ? "掛け払い" : "カード"}`,
        ),
        node("p", o.quote.terms),
      );
    if (o.tracking) card.append(node("p", `出荷・納品：${o.tracking}`));
    const actions = node("div", undefined, "actions");
    if (["requested", "quoted"].includes(o.status)) {
      actions.append(
        action("見積り・条件を設定", () => openQuote(o)),
        action("受付を取り消す", async () => {
          if (confirm("この受付を取り消しますか？"))
            await api("cancel", { body: { id: o.id } });
        }),
      );
    }
    if (["paid", "invoice_due"].includes(o.status))
      actions.append(
        action("出荷・納品を記録", async () => {
          const tracking = prompt(
            "配送会社・追跡番号、または直接納品日を入力してください。",
            o.tracking ?? "",
          );
          if (tracking) await api("ship", { body: { id: o.id, tracking } });
        }),
      );
    card.append(actions);
    $("#orders").append(card);
  }
  if (!orders.length) $("#orders").append(node("p", "受注はまだありません。"));
}
function openQuote(o) {
  selected = o;
  const f = $("#quote-form");
  f.reset();
  f.elements.id.value = o.id;
  f.elements.shipping.value = o.quote?.shipping ?? "";
  f.elements.paymentMethod.value = o.quote?.paymentMethod ?? "card";
  f.elements.paymentMethod.options[1].disabled = o.channel !== "wholesale";
  f.elements.customerRef.value = o.quote?.customerRef ?? "";
  f.elements.invoiceMonth.value = o.quote?.invoiceMonth ?? "";
  f.elements.terms.value = o.quote?.terms ?? "";
  $("#quote-items").replaceChildren();
  (o.quote?.items ?? o.items).forEach((i, n) => {
    const row = node("div", undefined, "quote-row");
    for (const [key, label, type, value] of [
      ["name", "商品名", "text", i.name],
      ["unit", "内容量・規格", "text", i.unit ?? ""],
      ["quantity", "数量", "number", i.quantity],
      [
        "unitPrice",
        "税込単価（円）",
        "number",
        i.unitPrice ?? i.suggestedPrice ?? "",
      ],
    ]) {
      const l = node("label", label),
        input = node("input");
      input.name = `${key}-${n}`;
      input.type = type;
      input.required = true;
      input.value = value;
      if (type === "number") {
        input.min = key === "quantity" ? 1 : 0;
        input.step = 1;
        input.max = key === "quantity" ? 1000 : 10000000;
      }
      l.append(input);
      row.append(l);
    }
    $("#quote-items").append(row);
  });
  $("#quote-dialog").showModal();
}
$("#quote-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.currentTarget;
  const b = e.submitter;
  b.disabled = true;
  try {
    const items = (selected.quote?.items ?? selected.items).map((i, n) => ({
      id: i.id,
      name: f.elements[`name-${n}`].value,
      unit: f.elements[`unit-${n}`].value,
      quantity: Number(f.elements[`quantity-${n}`].value),
      unitPrice: Number(f.elements[`unitPrice-${n}`].value),
    }));
    await api("quote", {
      body: {
        id: selected.id,
        items,
        shipping: Number(f.elements.shipping.value),
        paymentMethod: f.elements.paymentMethod.value,
        customerRef: f.elements.customerRef.value,
        invoiceMonth: f.elements.invoiceMonth.value,
        terms: f.elements.terms.value,
      },
    });
    $("#quote-dialog").close();
    await load();
  } catch (err) {
    alert(err.message);
  } finally {
    b.disabled = false;
  }
});
$("#close-dialog").addEventListener("click", () => $("#quote-dialog").close());
function renderInvoices(invoices) {
  const box = $("#invoices");
  box.replaceChildren();
  for (const i of invoices) {
    const p = node("div", undefined, "panel");
    p.append(
      node("h3", `${i.month} / ${i.customer_ref}`),
      node(
        "p",
        `請求集計額（税込）：${yen(i.amount)} / ${i.status === "paid" ? "入金済み" : "未入金"}`,
      ),
      node("p", `集計番号：${i.id}`, "muted"),
      node("p", `対象注文：${i.orderIds.join("、")}`, "muted"),
    );
    if (i.status === "unpaid")
      p.append(
        action("銀行入金を確認済みにする", async () => {
          if (confirm(`${yen(i.amount)}の銀行入金を確認しましたか？`))
            await api("settle-invoice", { body: { id: i.id } });
        }),
      );
    box.append(p);
  }
}
$("#login").addEventListener("submit", async (e) => {
  e.preventDefault();
  await run(async () => {
    await api("login", { body: { password: $("#password").value } });
    $("#password").value = "";
  });
});
$("#logout").addEventListener("click", async () => {
  await run(() => api("logout", { body: {} }));
  $("#admin").hidden = true;
  $("#orders").replaceChildren();
  $("#invoices").replaceChildren();
  $("#login").hidden = false;
  message("ログアウトしました。");
});
$("#reload").addEventListener("click", load);
$("#close-month").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.currentTarget;
  if (confirm("対象月を締めます。締め後は同じ取引先・月への追加はできません。"))
    await run(() =>
      api("close-month", {
        body: {
          customerRef: f.elements.customerRef.value,
          month: f.elements.month.value,
        },
      }),
    );
});
await load();
