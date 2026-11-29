import { $, api, node, message, yen } from "./commerce-client.js";
let products = [];
const form = $("#order-form");
form.addEventListener("change", () => {
  const wholesale = form.elements.channel.value === "wholesale";
  $("#company-label").hidden = !wholesale;
  form.elements.company.required = wholesale;
  $("#payment-label").hidden = !wholesale;
  if (!wholesale) form.elements.paymentPreference.value = "card";
});
try {
  const data = await api("catalog");
  products = data.products;
  for (const p of products) {
    const card = node("article", undefined, "product"),
      img = node("img");
    img.src = p.image || "assets/vegetables-720-v2.webp";
    img.alt = p.name;
    const label = node("label", "希望数量"),
      input = node("input");
    input.type = "number";
    input.min = 0;
    input.max = 1000;
    input.value = 0;
    input.name = p.id;
    input.disabled = !p.available;
    input.setAttribute("aria-label", `${p.name}の希望数量`);
    label.append(input);
    card.append(img, node("h3", p.name), node("p", p.status, "muted"));
    if (p.unit) card.append(node("p", p.unit, "muted"));
    card.append(
      node(
        "p",
        p.retailPrice === null
          ? "価格はお見積り"
          : `一般販売 ${yen(p.retailPrice)}（税込）`,
      ),
    );
    if (p.nextStart && !p.available)
      card.append(node("p", `${p.nextStart} 出荷開始予定`, "muted"));
    if(p.wholesaleMinimum > 1) card.append(node("p", `卸の最小注文：${p.wholesaleMinimum}単位`, "muted"));
    card.append(label);
    $("#products").append(card);
  }
  $("#order-fields").disabled = !data.enabled;
  if (!data.enabled)
    message("オンライン受付は準備中です。お問い合わせからご相談ください。");
} catch (e) {
  message(e.message, true);
}
form.addEventListener("submit", async (e) => {
  e.preventDefault();
  $("#submit").disabled = true;
  message("送信しています…");
  try {
    const f = new FormData(form);
    let pending;
    try {
      pending = JSON.parse(sessionStorage.getItem("bf-pending"));
    } catch {}
    if (!pending) {
      pending = {
        requestKey: crypto.randomUUID(),
        accessToken: Array.from(
          crypto.getRandomValues(new Uint8Array(32)),
          (n) => n.toString(16).padStart(2, "0"),
        ).join(""),
      };
      sessionStorage.setItem("bf-pending", JSON.stringify(pending));
    }
    const customer = Object.fromEntries(
      ["name", "company", "email", "phone", "postal", "address"].map((k) => [
        k,
        String(f.get(k) ?? ""),
      ]),
    );
    const result = await api("submit", {
      body: {
        ...pending,
        channel: f.get("channel"),
        paymentPreference: f.get("paymentPreference"),
        customer,
        note: f.get("note"),
        items: products
          .map((p) => ({ id: p.id, quantity: Number(f.get(p.id)) }))
          .filter((p) => p.quantity > 0),
      },
    });
    const link = `order.html#${new URLSearchParams({ id: result.id, token: pending.accessToken })}`;
    sessionStorage.setItem(`bf-order-${result.id}`, pending.accessToken);
    sessionStorage.removeItem("bf-pending");
    $("#order-link").href = link;
    $("#order-number").textContent = `受付番号：${result.id}`;
    form.hidden = true;
    $("#receipt").hidden = false;
    message("受付が完了しました。");
    $("#receipt").scrollIntoView({ behavior: "smooth" });
  } catch (err) {
    message(err.message, true);
  } finally {
    $("#submit").disabled = false;
  }
});
