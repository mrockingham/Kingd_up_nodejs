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
| `STRIPE_LIVE_SECRET_KEY` | The live secret key. A restricted key needs Customers and Checkout Sessions write and PaymentIntents and Charges read. |
| `STRIPE_LIVE_WEBHOOK_SECRET` | The signing secret of a live endpoint for `checkout.session.completed` at `/stripe-webhook` |
| `LIVE_CHECKOUT_ENABLED` | `true` |

If any value is missing, checkout turns off and the server log names what is missing. Setting `LIVE_CHECKOUT_ENABLED` back to `false` stops new live checkouts. Payments already taken are still processed, so leave the live key and webhook secret in place.

Each paid live order is created in Printful as a draft, and Printful charges nothing until you approve it there. Set `PRINTFUL_AUTO_CONFIRM` to `true` to submit paid orders for printing automatically.

If Printful does not accept an order, Stripe retries the webhook, and an admin can retry it from the dashboard. An order that was fully refunded before it reached Printful is not sent. Refunds after that must be cancelled in Printful by hand.

## Shipping

The shop asks for the delivery address before payment. The backend asks Printful what it charges to ship those items there, and the shopper pays exactly that, in test mode too. The address can't be changed on the Stripe page, because the price depends on it. Orders go to the United States and Canada.

## Sales tax

Stripe Tax calculates sales tax, and it is off by default. Set `STRIPE_LIVE_TAX_ENABLED` to `true` for live payments and `STRIPE_TAX_ENABLED` to `true` for the sandbox. Before turning either on, set the business address and default product tax code under Tax in that Stripe mode, and add a registration for each state where the business is registered. Stripe adds no tax in places without a registration. If Stripe Tax isn't set up, checkout fails while the setting is on.

## Tests

See [test/README.md](test/README.md).

## Design studio

The studio reads two admin-only routes. Both only read from Printful, and neither returns the key.

- `GET /api/admin/printful/status` gives the stores the key can see, their type, and whether the key may create products. A value is null when Printful doesn't say. Listing stores needs the key's `stores_list` permission and creating products needs `sync_products`. Printful only accepts new products through its API in stores of type `native` (Manual orders / API).
- `GET /api/admin/printful/garments/:key` (`tee`, `hoodie` or `sweatpants`) gives a blank's colors, sizes, costs, print areas and garment pictures. It is kept in memory for an hour.
