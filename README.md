# Buji

Buji tracks recurring expenses in RWF, USD and EUR. It starts with the five monthly subscriptions and three yearly domains you listed. Enter each actual price and billing currency using **Set price**.

## Local preview

Run from this checkout with Node.js 22.13 or newer in the Node 22 line. Open [the local preview](http://127.0.0.1:3000) and select **Set price** on a subscription.

```sh
npm run dev
```

The localhost preview uses its own SQLite database in `data/` and opens directly. The production domain uses Gatekeeper for all public requests. The local app has no packages to install. Run `npm test` for the native tests.

## VPS update

The production domain is `buji.haguma.com`. Caddy should use `frontend_buiji_subs:80` on the existing `caddy_network`. Run these on the VPS from your Buji checkout after completing the first-time setup below.

```sh
git pull --ff-only origin main &&
export BUJI_RELEASE=$(git rev-parse --short HEAD) &&
docker compose config --quiet &&
docker compose up -d --build
```

To stop Buji and retain its database, run `docker compose stop` in the same folder. To restart the same containers, run `docker compose start`.

### First-time setup

1. Clone [the GitHub repo](https://github.com/FabHaguma/buiji-subs) into your chosen folder on the VPS. In the checkout, copy `.env.example` to `.env`. Generate one Buji-only key with `openssl rand -hex 32` and put it on the `BUJI_INGRESS_KEY` line. Keep `.env` private. Run the VPS update commands above.
2. In your Gatekeeper checkout on the VPS, append the following object to the existing `PROTECTED_APPS` JSON array in `backend/.env`. Keep the other registered apps and the existing `haguma.com` cookie domain. Apply the Gatekeeper configuration from that checkout.

   ```json
   {"id":"buji","name":"Buji","url":"https://buji.haguma.com"}
   ```

   ```sh
   docker compose --env-file backend/.env -f compose.production.yaml config --quiet &&
     docker compose --env-file backend/.env -f compose.production.yaml up -d backend_gatekeeper
   ```

3. Use `docker inspect caddy_proxy --format '{{range .Mounts}}{{println .Source .Destination}}{{end}}'` to locate the mounted Caddyfile. Merge only the [Buji site block](deploy/Caddyfile.buji.example) into that file. Use the existing Gatekeeper `PROXY_AUTH_SECRET` for the first placeholder and the new Buji `.env` key for the second. Edit the actual file on the VPS and keep both keys private. Validate, then reload using the Caddy container shown in the existing VPS configuration.

   ```sh
   docker exec caddy_proxy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile &&
     docker exec caddy_proxy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
   ```

4. Open [buji.haguma.com](https://buji.haguma.com/) in a private browser window. It should redirect to Gatekeeper and return to Buji after sign-in. From the checkout, use `docker compose ps` and `docker compose logs --tail=60` if the page fails to load.

## How estimates work

- The banner's monthly estimate adds monthly bills. The yearly estimate shows 12 months of monthly bills plus yearly bills. The banner flags missing prices and conversions waiting for rates.
- Open **Budget planner** to set a monthly or yearly limit in any supported currency. The monthly plan spreads yearly bills across 12 months. Turn off **In plan** to remove the subscription's cost from that plan.
- Open a subscription's edit form and choose **Archive** when its billing stops. **Archived** keeps its payment history and lets you restore it. Estimates, plans, and upcoming renewals use active subscriptions.
- The server fetches EUR-based rates from the [daily exchange-rate feed](https://github.com/fawazahmed0/exchange-api). It tries the dated jsDelivr feed if needed and keeps the newest valid rate set in SQLite. The dashboard shows the rate date and flags saved rates when the feed is stale or unreachable.
- **Export JSON** downloads subscriptions, display settings, the budget, scenario switches, and saved rates. The `amountMinor` and `budgetMinor` fields are cents for USD and EUR and whole francs for RWF. `null` means no amount has been entered.
- **Payments** shows the bank debits you recorded and the next expected charge for subscriptions with a renewal date. Enter the amount from your receipt in USD or EUR, plus the RWF debit from your bank, to see the effective exchange rate. You can compare it with the daily reference for the payment date or enter a rate yourself. The difference includes any costs reflected in the debit and may also reflect differences in timing between the payment and the reference.
- Select a subscription's name to see its payment history and exchange cost. Compared payments show an average difference in RWF per payment and the overall percentage difference between total debits and total reference cost. Daily and manually entered references are shown separately.
- **Import history** accepts prepared Buji payment JSON with a `buji-payment-import` type and a `payments` array. Each row has a name, `paidOn` date, currency, `amountMinor`, and stable `importKey`. Reusing a file skips entries already imported. The regular JSON export also includes payments.
- The Compose volume `buiji-subs_buji_data` contains the SQLite database. Back up the full volume with the backend service stopped, or use a SQLite-aware backup while it runs. `docker compose stop` retains the volume.
