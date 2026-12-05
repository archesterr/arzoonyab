# ارزون‌یاب (arzoonyab)

Live price search across Iranian shops. One query fans out to every site; results come back with
shipping, guarantee, an original/replica flag, and installment math (SnappPay, DigiPay, Tara, ...)
against the cheapest one-time price. Paid by monthly subscription through ZarinPal.

- Zero npm dependencies: Node 22 built-ins only (HTTP, SQLite, crypto, fetch). Nothing to audit or update but Node.
- Runtime image: distroless, non-root, read-only filesystem, all capabilities dropped.
- PWA: installable on phones, works offline for the app shell; prices are never cached.

Domain: https://arzoonyab.arrchester.ir

## Deploy (Iran server)

```sh
git clone git@github.com:archesterr/arzoonyab.git && cd arzoonyab
cp .env.example .env                       # set ZARINPAL_MERCHANT
docker compose up -d --build               # or `docker compose pull` to use the CI image from ghcr.io

sudo cp deploy/nginx/arzoonyab.conf /etc/nginx/conf.d/
sudo certbot certonly --webroot -w /var/www/certbot -d arzoonyab.arrchester.ir
sudo nginx -t && sudo systemctl reload nginx
```

The app listens on `127.0.0.1:8080` only; nginx terminates TLS and rate-limits `/api/`.

## Font

The UI uses **Vazirmatn** (open source, OFL), the standard Persian screen font. The Docker build
downloads a pinned version from the npm registry and serves it from your own domain (no CDN, nothing
blocked for users). For local development without Docker, put `Vazirmatn.woff2` in `public/fonts/`.

## First run checks

```sh
docker compose run --rm app scripts/probe.js "swatch moonswatch"
```
Shows raw upstream JSON next to what each adapter parsed. Adapters were written without access to
Iranian sites, so if one parses 0 items, fix the field names in `src/adapters/<site>.js`.
Also confirm Basalam's price unit (rial vs toman).

## Admin

Register in the app, then make yourself admin:

```sh
docker compose exec app /nodejs/bin/node --disable-warning=ExperimentalWarning src/cli.js make-admin 0912xxxxxxx
```

The **کاربران** tab lets you add or remove days, expire or ban users. Same from the CLI (`src/cli.js <command>`):

| command | what it does |
|---|---|
| `extend <phone> <days>` | add days (negative to shorten); stacks on remaining time |
| `expire <phone>` / `ban <phone>` / `unban <phone>` | |
| `users`, `payments`, `plans`, `bnpl` | list |
| `plan-set <id\|new> <title> <days> <price_toman> [active]` | subscription plans |
| `bnpl`, `bnpl-set`, `bnpl-note`, `bnpl-on`, `bnpl-off` | installment plans (see below) |
| `backup [path]` | consistent copy of the database, safe while running |
| `inspect <shop or torob url> [price]` | run the shop-page check on one link and print where each fact came from |
| `diagnose <name> [model]` | raw data from every source for one search, plus the shop check on the first offers |
| `shops`, `shop-add <domain> <label>`, `shop-rm <domain>` | extra WooCommerce shops (see below) |

## More shops (WooCommerce)

Most small Iranian online shops run WordPress + WooCommerce, which has a public product search API.
Add any of them without code changes; the next search includes it:

```sh
docker compose exec app /nodejs/bin/node --disable-warning=ExperimentalWarning src/cli.js shop-add example-shop.ir "فروشگاه نمونه"
```

`shop-add` first calls `https://<domain>/wp-json/wc/store/v1/products` and refuses the shop if that
API doesn't answer (not WooCommerce, API disabled, or behind a firewall). Prices are converted from
IRR, IRT, IRHT and IRHR to toman. To check whether a site is WooCommerce before adding it, open
`https://<domain>/wp-json/wc/store/v1/products?per_page=1` in a browser: a JSON list means yes.

### Provider icons

At startup the server downloads each provider's own icon from its official site (the icon the site declares
in its `<head>`), caches it in the data volume (`/data/logos/`) and serves it from `/logos/` with a sandbox
CSP. Missing ones are retried every 6 hours. To use a different file, put `<provider>.svg|png|webp` in
`public/bnpl/`; it wins over the downloaded one.

### Shop-page check

Every offer on screen is checked on the shop's own product page (batches of 10, `POST /api/verify`):
the price and stock from the page's schema.org/OpenGraph data, shipping when published, and which installment
providers the shop accepts: from the gateways a WooCommerce shop has enabled at checkout (its public Store API
cart, cached 12h per shop), from the provider scripts/names on the page, and from the listing. Out-of-stock offers are removed, changed prices are updated, plans are recomputed on
the checked price. The server only fetches links it signed in the search response, and never private or internal
addresses (every redirect hop is re-checked).

### Installment plans

An offer shows a plan only when the seller is confirmed to accept that provider (from the listing or the shop
page) and every number of the plan is known. Nothing is shown as "unknown". Two kinds of plan:

- `fee`: a flat markup on the price (SnappPay 4 installments: 0%)
- `apr`: a yearly rate repaid as a loan (Azkivam 12 months: 22–26%); the total is the real amortized total

Seeded from public sources (Dec 2026): SnappPay 4, TorobPay 4, Tara 2 (all 0%), Azkivam 12 and 18 months (22–26%).
DigiPay and Lendo don't publish a fixed fee table, so their plans stay hidden until you enter real terms.
Providers change terms; keep them current:

```sh
arz bnpl                                                       # list
arz bnpl-set digipay-4 digipay "دیجی‌پی ۴ قسطه" 4 fee 5 5 1    # e.g. a 5% fee, first installment at checkout
arz bnpl-note digipay-4 "قسط اول ۲۵٪ موقع خرید"
arz bnpl-off lendo
```

## More shops (WooCommerce)

Most small Iranian online shops run WordPress + WooCommerce, which has a public product search API.
Add any of them without code changes; the next search includes it:

```sh
docker compose exec app /nodejs/bin/node --disable-warning=ExperimentalWarning src/cli.js shop-add example-shop.ir "فروشگاه نمونه"
```

`shop-add` first calls `https://<domain>/wp-json/wc/store/v1/products` and refuses the shop if that
API doesn't answer (not WooCommerce, API disabled, or behind a firewall). Prices are converted from
IRR, IRT, IRHT and IRHR to toman. To check whether a site is WooCommerce before adding it, open
`https://<domain>/wp-json/wc/store/v1/products?per_page=1` in a browser: a JSON list means yes.

## Develop

```sh
COOKIE_SECURE=0 npm start    # http://localhost:8080
npm test
```

Add a site: create `src/adapters/<site>.js` exporting `{ id, label, search(query, signal) }` that returns
`[{ title, seller, price /* toman */, link, text }]`, then list it in `src/adapters/index.js`.

CI runs the tests on every push and publishes `ghcr.io/archesterr/arzoonyab` from `main`.
