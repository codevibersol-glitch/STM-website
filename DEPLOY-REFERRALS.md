# Deploy the referral program

Do this only after review. The tables are additive and idempotent. With `REFERRALS_ENABLED` left unset or `false`, a deploy creates the tables and serves nothing new: routes return 404, and register, checkout, and webhooks do not write referral rows.

The site deploy is the Netlify site for stm-wow.com. `stm-website` vendors the API. Do **not** run `node scripts/sync-api.mjs` for this release. A full sync would also ship unrelated tables. The referral files are already copied into `stm-website/api/`. The Netlify build command is `npm run build` for that reason.

## 1. Snapshot the production database

```text
turso db show stm
turso db shell stm .dump > stm-pre-referrals.sql
```

Keep that dump. It is the rollback copy of the data. The migration does not drop or rewrite existing tables, but take the snapshot anyway.

## 2. Confirm the Stripe webhook

The live endpoint `https://stm-wow.com/api/webhooks/stripe` should already receive:

- `checkout.session.completed`
- `invoice.paid`
- `charge.refunded`
- `credit_note.created`
- `charge.dispute.created`
- `charge.dispute.closed`
- `charge.dispute.funds_withdrawn`

No new event types are required. Do not create a second endpoint. Do not change the signing secret unless you intend to rotate it.

Credit payouts use a negative [customer balance transaction](https://docs.stripe.com/api/customer_balance_transactions/create) (`amount` negative, currency `eur`) with idempotency key `stm-referral-credit-<payout id>`. Stripe applies that credit to the next **invoice**. It does not pay for a one-time Founder Checkout payment.

Cash payouts use Connect Express. The referrer opens an Account Link, we store the connected account id, and a request of at least €50 creates a Transfer in EUR when `payouts_enabled` is true and the risk rules are clear. Idempotency key: `stm-referral-transfer-<payout id>`. Webhooks to add on the existing endpoint, not a second one: `account.updated`, `transfer.created`, `transfer.reversed`, `payout.failed`.

A daily scheduled function `referral-release` (06:15 UTC) releases matured commissions. Reversed and dispute-held rows are skipped. That release does not send money. The same run retries cash holds whose risk rules have cleared, and that retry is the only scheduled money movement.

## 3. Env vars

Set these on the **production** Netlify context only after the snapshot. Do not point a deploy preview at the production `DATABASE_URL`.

| Name | Value |
|---|---|
| `REFERRALS_ENABLED` | `false` for the first production deploy |
| `VITE_REFERRALS_ENABLED` | `true` only on the production build that should show the header link, home banner, and pricing banner. The static site cannot read the API flag. Leave it unset until go-live. |
| `REFERRAL_PAYOUT_KEY` | 32 bytes, base64 or 64 hex characters. Generate locally. Never commit it. |
| `REFERRAL_IP_SALT` | a long random string. Falls back to `SESSION_SECRET` if empty. |
| `REFERRALS_ALLOW_LIVE_STRIPE` | `false` until credit and Connect transfers may use the live secret |
| `REFERRAL_CONNECT_COUNTRY` | two-letter country for new Express accounts. Default `ES`, matching the platform |
| `REFERRAL_CASH_MONTHLY_CAP_CENTS` | optional. Default `50000` (€500). Cash above the month's cap is held and retried |

`sk_live_` is refused for referral credit unless `REFERRALS_ALLOW_LIVE_STRIPE=true`. Test keys (`sk_test_`) are allowed without that flag. This task did not call Stripe live.

Preview and branch deploys need their own `DATABASE_URL` and `DATABASE_AUTH_TOKEN` if you ever turn the flag on there. A preview that inherits production database credentials will migrate production, because `migrate.ts` runs on every boot.

## 4. Deploy dark

1. Commit and push the reviewed branches yourself.
2. Deploy production with `REFERRALS_ENABLED=false`.
3. Hit `https://stm-wow.com/api/health`. The boot runs the migration.
4. Confirm `GET /api/referrals/me` is 404.
5. Confirm an ordinary account and a test checkout still work. No referral rows should appear.

## 5. Backfill codes

Still with the flag **off**, codes are not created. Turn the flag on only when you want the program visible, then backfill.

From a machine that has the production URL and token, after the dark deploy is healthy:

```text
$env:DATABASE_URL = '<production libsql url>'
$env:DATABASE_AUTH_TOKEN = '<token>'
$env:REFERRALS_ENABLED = 'true'
npx tsx scripts/backfill-referral-codes.ts
npx tsx scripts/backfill-referral-codes.ts --allow-remote --apply
```

The first command is a dry run and prints the missing count. The second writes. It refuses a remote database without `--allow-remote`. It is safe to run again. `GET /api/referrals/me` also creates a code if one is missing.

Run the script from `stm-api` (or from `stm-website/api`, same script).

## 6. Flip the flag

Set `REFERRALS_ENABLED=true` on production and redeploy, or restart the function so the new value is read. Then:

- Open `/referrals` and an account. A signed-in account should show a code.
- Open `/r/<CODE>`. It should redirect to `/?ref=<CODE>` without setting a cookie until the visitor agrees.
- Create a **new** test account with the code. An old account must not become attributed.
- Pay with a **test** clock or a test-mode key if you still have one. Do not use a live card for the first check if you can avoid it.
- Confirm one `referral_commissions` row, status `pending`, available 30 days out.
- Refund it in Stripe and confirm a reversal row. A second delivery of the same refund must not reverse twice.
- Request a cash payout under €50 and confirm it is rejected.
- With a **test** key, click Set up cash payouts, finish Express onboarding, then request €50. A clear account receives a Transfer. An account younger than 30 days, a reversal in the last 60 days, a shared card or IP hash, or a month over the cap stays `held` and is retried by the daily job. Nobody has to approve it.
- Leave `REFERRALS_ALLOW_LIVE_STRIPE` unset until the platform profile is complete and the balance can fund EUR transfers. Test keys work without that flag. A live key does nothing until the flag is `true`.

The scheduled function is `netlify/functions/referral-release.ts`. Netlify runs it when the site is deployed. It does not exist until this branch is deployed.

## 7. Rollback

1. Set `REFERRALS_ENABLED=false` and `REFERRALS_ALLOW_LIVE_STRIPE=false`.
2. Redeploy or restart. Routes go back to 404. New payments stop creating commissions. Existing rows stay where they are.
3. Do not drop the tables in the first rollback. They are inert while the flag is off.
4. If a credit balance transaction was created by mistake, reverse it with an opposite customer balance transaction. Stripe will not unapply credit that already paid an invoice.
5. Restore the database from `stm-pre-referrals.sql` only if the migration itself damaged existing data. That is not the expected path.

## One-time Stripe dashboard setup

Do this once on the platform account before setting `REFERRALS_ALLOW_LIVE_STRIPE=true`.

1. Settings → Connect settings → complete the platform profile (business details, brand color, icon, support URL). Express accounts cannot be created until this is done.
2. Choose Express. Enable the countries you will pay. The platform account is Spain, and new Express accounts default to `ES`. They request the `transfers` capability.
3. Confirm the platform default currency is **eur**. Transfers are created in EUR. A non-EUR balance cannot fund them.
4. On the existing webhook endpoint, add `account.updated`, `transfer.created`, `transfer.reversed`, and `payout.failed`. Do not add a second endpoint.
5. Put funds in the EUR platform balance before the first live transfer. Card fees still apply to customer charges. A Transfer to a connected account in the same country and currency is not a separate platform fee. The connected account's own bank payout can carry Stripe's payout fee, and a cross-border payout costs more. Express payouts to the bank are created by Stripe, not by this app. `payout.failed` is recorded for the owner and does not reverse the transfer.

## What this release does not include

- A bonus on credit versus cash
- A discount for the buyer
- Vanity codes
- Email statements
- An EU cookie-consent banner for the rest of the site. The referral cookie itself is set only after the visitor agrees. Whether the existing analytics cookie needs a banner is a separate legal question.
