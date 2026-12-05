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

### Provider logos

Put official logo files in `public/bnpl/` named after the provider: `snapppay.svg`, `digipay.svg`,
`tara.svg`, `torobpay.svg`, `azkivam.svg`, `lendo.svg` (`.png`/`.webp` also work). They're picked up at
startup; without a file the app shows a coloured letter. Get the files from each provider's
merchant/press kit so you're using them as they allow.

### Installment plans

Every result lists every enabled plan, with the price change in toman and percent. Plans the seller is
confirmed to accept come first; the rest say "ask the seller". Two kinds of plan:

- `fee`: a flat markup on the price (SnappPay 4 installments: 0%)
- `apr`: a yearly rate repaid as a loan (DigiPay 12 months: 23%); the total is the real amortized total

Seeded from public comparisons (Dec 2026). A rate left empty (`-`) means the provider quotes it at checkout,
so the app shows "fee announced at payment" instead of guessing. Providers change terms; keep them current:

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
