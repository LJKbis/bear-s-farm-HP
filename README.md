# Bear’s Farm

Existing Vercel static HP plus a quote-first retail/wholesale order system.
The shop design uses the supplied itahanafarm.base.shop reference for white space and a simple product grid, with Bear’s Farm's existing logo/images.

## What is implemented

- `/shop.html`: retail/wholesale order requests. No historical/provisional selling prices.
- `/order.html`: private capability-link order view, quote acceptance, PAY.JP API v2 Payment Widgets.
- `/orders-admin.html`: password-protected administration, tax-inclusive quotes, shipping records, monthly wholesale invoice aggregation and bank settlement records.
- `/api/commerce`: server-priced payment flows, durable order/payment associations, provider idempotency keys, webhook token checking and server-side event/payment retrieval.
- Refund events put an order into manual payment review and prevent further shipment. Refund execution itself remains in PAY.JP's dashboard.
- PostgreSQL for production; SQLite for local development/testing only. No card fields are implemented or stored by this application.

## Local development

Node 22.13+ (24 recommended):

```sh
npm ci
cp .env.example .env.local
npm run dev
npm test
```

Set `COMMERCE_ENABLED=true` in `.env.local` to test order requests. Use synthetic customer data locally. Set a private `ADMIN_PASSWORD` of at least 16 characters and random `SESSION_SECRET` of at least 32 characters for admin login. Never commit `.env.local` or share real keys in chat.

The developer server listens on http://localhost:4173; the production flags default to disabled. With no PostgreSQL URL, local data is written only to ignored `.local/orders.sqlite`.

## Vercel deployment

Keep Framework = Other, Output Directory = `dist`. Serverless functions are in `api/`; no static build is needed. Use the same repository and Vercel project as the existing HP. Do not register a second public Site or change its audience/domain.

1. Provision a durable PostgreSQL database and configure `DATABASE_URL` with the provider's TLS settings (do not disable certificate validation). The migration runner uses exactly this URL: run `npm run db:init` once for the selected environment. Use separate databases for preview/test and production.
2. Configure environment variables listed in `.env.example`. `APP_ORIGIN` must match the exact canonical origin, with no trailing slash. Redirect alternate hostnames to it. For a preview deployment use its own exact origin.
3. Configure PAY.JP **API v2** test public/secret keys. `payments.js` is loaded from PAY.JP; do not substitute API v1 `payjp.js` or bundle the hosted iframe script.
4. Configure PAY.JP webhook `https://YOUR_ORIGIN/api/commerce?action=webhook` and `PAYJP_WEBHOOK_TOKEN`. Subscribe to payment flow and refund events. The handler re-fetches authoritative state, then acknowledges duplicates. Monitor failures and resend failed events from PAY.JP; their retry window is finite.
5. Enable requests (`COMMERCE_ENABLED=true`) only in the intended environment. Enable card checkout separately with `PAYMENTS_ENABLED=true`. `PAYJP_LIVE_ENABLED` stays false for test keys.
6. Test 3DS success/failure, abandoned authentication, browser return, webhook delivery and duplicate delivery using PAY.JP's test environment. Real provider and PostgreSQL deployment checks have not yet been run.
7. Before live operation, finish product/pack sizes/prices, shipping zones/fees, seller/legal and privacy information, refund terms, wholesale approval criteria, month closing/payment deadlines, bank details and tax-invoice requirements. Publish the actual terms; the quote form must contain the applicable delivery/cancellation/payment terms. Then set live keys and explicitly enable live mode.

## Operating workflow

1. Customer requests quantities and saves their private order link. Submitting is not a purchase or payment.
2. Staff checks harvest availability, actual pack sizes, pricing and customer eligibility. Staff enters a quote with a payment method, tax-inclusive unit prices, shipping and terms.
3. Staff informs the customer through the normal contact channel that their order page has been updated. **No automated email/LINE sending is implemented.** The customer reopens their saved link.
4. Card: customer confirms the displayed revision and pays inside the PAY.JP iframe. The server verifies currency/amount/mode and provider status before marking paid. A second click or network retry reuses the same flow.
5. Wholesale invoice: staff explicitly assigns a customer code, billing month and terms. The customer accepts the quote; this is not marked as paid. Staff records shipment/delivery.
6. Close each customer/month after all accepted orders have shipped; late acceptance in that month is blocked. The summary preserves the exact order IDs. Confirm an actual bank deposit before marking the monthly aggregate paid. Repeated closing/settlement does not duplicate charges.

## Deliberate limits / remaining setup

- This is an initial quote-first implementation. No fixed-price instant retail checkout, stock reservation, wholesale member account, automated reminders, or downloadable statutory invoice is claimed.
- Month closing produces an internal billing aggregate, not a legally complete issued invoice. Seller/tax/bank details and the invoice issuance workflow must be configured next.
- There are no confirmed selling prices or shipping rates. Test fixture values are synthetic and are not seeded into the shop.
- Shipment is manual and blocked for unpaid/unapproved/review orders. Reconcile refunds in PAY.JP before shipping; refund notifications can arrive late.
- PAY.JP creation uncertainty beyond 23h is stopped for manual reconciliation rather than creating a second potentially chargeable flow. Do not manually reset a pending order without checking PAY.JP.
- Admin sessions last one hour. Session/password rotation invalidates sessions by rotating `SESSION_SECRET`. Production should use individual administrator identities/MFA and audit logging as the team grows.
- SQLite tests validate business rules; a production PostgreSQL smoke test and real PAY.JP integration tests remain necessary. No deployment or live transaction is implied by passing unit tests.

## Official integration references

- https://docs.pay.jp/v2/guide/payments/paymentwidgets
- https://docs.pay.jp/v2/guide/developers/paymentsjs-reference
- https://docs.pay.jp/v2/guide/developers/event-webhook
- https://docs.pay.jp/v2/guide/developers/idempotency
- https://docs.pay.jp/v2/guide/status-management/refund

## 商品・出荷設定画面

`/products-admin.html` に管理者としてログインし、次の情報を登録できます。

- 商品名・カテゴリ・内容量／販売単位・既存の商品写真・公開／非公開
- 一般価格・卸価格（税込円）、卸の最小注文数量。未定の価格は空欄
- 個別相談／通年出荷／季節ごとの出荷
- 複数の出荷開始日・終了日（両端を含む、日本時間）、期間別の価格、翌年へのコピー
- 農園内メモ（一般向けAPIには出さない）

既存の7商品は「個別相談・価格未設定」で初期登録されます。初期価格・出荷期間を推測して登録しません。`npm run db:init` を再実行すると商品テーブルが追加され、すでに設定した商品は上書きされません。

季節出荷の期間外はショップから新規の注文希望を送信できません。通年／個別相談では受付が可能です。受付可能は在庫を保証する意味ではなく、引き続き農園が見積り時に収穫数量を確認します。日付は年を含む絶対日付で、毎年自動更新ではありません。翌年コピーで内容を確認して保存してください。

期間価格が空欄の場合は基本価格を使います。期間の重複・無効な日付・不正な価格は保存できません。一般向け一覧には一般価格だけを返します。卸価格と内部メモは管理者のみ参照できます。

新規注文には受付時点の規格と参考単価が保存され、見積りの入力値として使われます。設定の変更で過去の注文・見積り・決済金額は更新されません。見積りは農園側が確認・保存し、お客様の承認を経て確定します。

追加検証: 商品保存・再マイグレーション、競合更新、日付境界・年越し、日本時間、価格継承、公開情報の範囲、管理者認証、注文停止、注文時価格の固定。ローカル画面で翌年コピーと保存・再読み込みを確認しました。商品設定の確認用データはローカルSQLiteだけに保存し、Gitには含めません。
