# Retail Book

Retail management for Indian clothing shops, from a single store up to 50-store chains:
billing with GST, stock across stores, customers and reports.

## What it does (version 1)

- **Billing counter**: scan barcodes, discount % per item (starts at the item's max discount; going above asks first), cash/UPI/card/split, **udhaar on the customer's khata**, hold a bill and resume it, B2B bills with the buyer's GSTIN (IGST for another state), print an 80 mm receipt or A4 tax invoice (GST summary by rate, amount in words, your terms), or WhatsApp it. F2 scan, F9 complete, F10 save & print.
- **GST the shop's way**: each item's GST rate comes from its supplier (0/5/12/18%), and can be changed per item. No automatic switch by price. One setting decides whether tag prices include GST or GST is added on top of the net amount. Stores without a GSTIN issue bills of supply.
- **Fabric by the metre**: items are sold either by the piece or by the metre (e.g. 2.75 m), never mixed. Metres are stored as whole centimetres, never decimals.
- **Khata (udhaar)**: who owes what, days since the last udhaar, receive payments, WhatsApp reminders.
- **Returns and exchanges**: GST credit notes, stock goes back, and the refund is paid out or kept as store credit for the next bill.
- **Products**: sizes and colours, MRP, HSN, auto-generated barcodes, printable labels.
- **Stock**: per store, receiving goods from suppliers, transfers between stores (sent, then received), stock-take, low-stock list, full history of every change.
- **Customers**: found by mobile number, with purchase history and open store credit.
- **Reports**: daily sales, money collected by payment type, stores compared, GST summary by rate and HSN (CSV for your CA), best sellers, stock that hasn't sold in 60 days.
- **Works on PC, tablet and phone**: sidebar and keyboard shortcuts on PC (F2 scan, F4 customer, F8 all cash, F9 complete sale), icon rail on tablets, bottom tabs with a sticky pay bar on phones. Phone camera can scan barcodes (Chrome/Edge). "Install app" puts it on the desktop or home screen as its own window.
- **Staff roles**: owner (everything), store manager (their store: stock, returns, reports), cashier (billing).

## How it is kept robust

- Money is stored as whole paise, never decimals, and the database itself refuses a bill whose totals don't add up.
- Invoice numbers are gapless per store per financial year, even with many tills billing at once.
- A double tap or a network retry can never create two bills (each sale carries a one-time key).
- Stock can't go below zero by accident (owner can allow it). Two tills can't sell the last piece twice.
- Every business's data is separated; tests check that one shop can never read another's.
- The cart is saved on the device, so a reload or crash never loses a customer's bill.
- Clear, plain-language error messages; one broken screen never takes down the whole app.
- Graceful shutdown on deploys, database time-outs, health check, and crash logging.

## Admin console (for the Retail Book team)

Open `/admin` on the live site. It is completely separate from shop logins.

- **Sign-in**: mobile number and a password of at least 12 characters. Optional extra security (Account page): a 6-digit code from an authenticator app (Google Authenticator, Authy); each code works once. Five wrong tries lock the console for 15 minutes. Sessions end after 30 minutes idle or 8 hours in total.
- **What it shows**: all shops with search (shop, owner, mobile, store, GSTIN), plan (Starter, Growth, Chain), stores, staff, bills and sales, last activity; a shop's stores, staff logins and daily bills; platform totals; system health (database, uptime, memory, recent server errors); an audit log of every admin action.
- **What it can do**: suspend or reactivate a shop (everyone in it is logged out at once), change its plan, and reset a staff password (a temporary one, shown once; they must choose a new one when they log in).
- **First-time setup**: set `ADMIN_SETUP_KEY` on the server to a long random value (24+ characters), open `/admin/setup`, enter the key, your name, mobile number and a password. Setup closes for good once an admin exists; you may then remove the variable.
- **Optional extra wall**: `ADMIN_ALLOWED_IPS=1.2.3.4,5.6.7.8` hides the console from every other IP address.
- **Emergency tools** (run on the server, e.g. `railway ssh`): `node server/dist/src/admin-cli.js unlock|reset-2fa|reset-password <mobile>` and `... list`.

## Run it locally

Needs Node 22 and PostgreSQL 16.

```bash
cp .env.example .env            # then set DATABASE_URL
npm install
npm run build
npm run seed:demo               # optional demo shop: owner 9800000001 / demo12345
npm start                       # http://localhost:3000
```

For development with live reload: `npm run dev` (API on :3000) and `npm run dev:web` (web on :5173).

## Tests

```bash
npm test          # server tests against a real Postgres (TEST_DATABASE_URL, default retailbook_test)
npm run e2e       # browser tests of the real billing flow (run npm run build first)
npm run typecheck
```

GitHub Actions runs all three on every pull request.

## Deploy on Railway

1. Create a project with a **PostgreSQL** database and a service from this repo.
2. On the service, set `DATABASE_URL` to the database's reference variable (`${{Postgres.DATABASE_URL}}`) and `NODE_ENV=production`.
3. `railway.json` sets the build, start command and health check. Database changes are applied automatically on each start.
4. Recommended: turn on Railway's database backups, and use a separate staging environment for testing changes before production.

## Layout

```
server/   Fastify API, Postgres migrations, tests
web/      React app (installs on phones and tablets)
e2e/      Playwright browser tests
```
