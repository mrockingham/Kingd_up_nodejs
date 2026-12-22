# Kingd_up_nodejs

Backend for the King'd Up store: Express, Prisma and Postgres, with Stripe Checkout and Printful.

## Environment variables

| Name | Needed for |
| --- | --- |
| `DATABASE_URL` | Postgres |
| `JWT_SECRET` | Sign-in and guest carts. The server does not start without it. |
| `FRONTEND_URL` | Where Stripe returns shoppers. Defaults to https://www.kingdup.com |
| `PRINTFUL_API_KEY`, `PRINTFUL_BASE_URL` | Catalog sync and orders. The base URL is https://api.printful.com |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Test checkout. Only a test key is accepted here. |
| `EMAIL_USER`, `EMAIL_PASS` | Contact form |

## Live checkout

Live checkout is off by default. To turn it on, set all of these:

| Name | Value |
| --- | --- |
| `STRIPE_LIVE_SECRET_KEY` | The live secret key. A restricted key needs Checkout Sessions write and PaymentIntents and Charges read. |
| `STRIPE_LIVE_WEBHOOK_SECRET` | The signing secret of a live endpoint for `checkout.session.completed` at `/stripe-webhook` |
| `LIVE_SHIPPING_CENTS` | The flat shipping price in cents, such as `699` |
| `LIVE_CHECKOUT_ENABLED` | `true` |

If any value is missing, checkout turns off and the server log names what is missing. Setting `LIVE_CHECKOUT_ENABLED` back to `false` stops new live checkouts. Payments already taken are still processed, so leave the live key and webhook secret in place.

Each paid live order is created in Printful as a draft, and Printful charges nothing until you approve it there. Set `PRINTFUL_AUTO_CONFIRM` to `true` to submit paid orders for printing automatically.

If Printful does not accept an order, Stripe retries the webhook, and an admin can retry it from the dashboard. An order that was fully refunded before it reached Printful is not sent. Refunds after that must be cancelled in Printful by hand.

Sales tax is not calculated.

## Tests

See [test/README.md](test/README.md).
