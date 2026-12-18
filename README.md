# BoxPulse

A local dashboard for tracking which products hold the featured offer on Trendyol. BoxPulse checks Buy Box rank and price in batches, then flags products that gained or lost position so sellers can review them.

**Node.js · Express · SQLite · JavaScript**

![BoxPulse demo showing 25 products, with 8 in first place, 9 close behind and 8 outside the top three](docs/dashboard.png)

## Try it locally

Use Node.js 22.16+ or 24 LTS. No seller account, API keys or database setup required.

```sh
git clone https://github.com/civandemr/BoxPulse.git
cd BoxPulse
npm ci
npm start
```

Open [127.0.0.1:3000](http://127.0.0.1:3000). The Turkish interface opens a demo session and scans 25 sample products in three batches.

- **Ürünler** shows the product list. Green means first place, amber means second or third, and red means fourth or lower.
- **Barkodlar** lets you try a smaller watch list. Paste `8680201100023, 8680201100085` and select **Buybox Sorgula**.
- **Tüm Ürünleri Otomatik Tara** restores the full sample catalog.

Demo prices, orders and performance metrics are simulated. The demo uses in-memory SQLite and resets when the server stops. Sample ranks are fixed so repeated scans are reproducible.

## How monitoring works

1. The browser sends a watch list to Express. The server validates barcode syntax and keeps each session's products separate.
2. A background job checks up to ten barcodes per request. The next run is scheduled after the previous run finishes to prevent overlapping polls.
3. SQLite stores the latest rank and price. The first observation sets a baseline. A subsequent rank change creates an alert with both positions.
4. The dashboard checks for unread alerts every 30 seconds. Sellers can opt into browser notifications.

## Tests

Run `npm test` with Node's built-in test runner. The integration tests exercise the HTTP routes and SQLite, including a simulated move from third to first place, duplicate alert prevention, session isolation, input validation and logout. They also check that demo polling skips the marketplace API.

## Optional live adapter

The read-only Trendyol Buy Box adapter is **experimental**. It has not been verified end to end with a live seller account. Only manual barcode queries and scheduled rank checks are wired to the adapter. Catalog import, order history, store metrics and pricing actions are demo features. BoxPulse never submits a price change to Trendyol.

For local development, copy `.env.example` to `.env`, set `MOCK_MODE=false` and generate a unique key for `SECRET_KEY` with:

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Restart the server and enter seller credentials in the local UI. Live mode encrypts the API key and secret with AES-256-GCM before saving them in SQLite. Keep the same encryption key across restarts. Keep both `.env` and `data/` private.

The server binds to loopback. Use it on a trusted personal machine. It has no account authentication layer for shared hosting.
