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
| `RESEND_API_KEY`, `EMAIL_FROM` | Order emails and the contact form. Both are needed, and no email is sent without them. `EMAIL_FROM` looks like `King'd Up <orders@kingdup.com>` and its domain must be verified in Resend. |
| `EMAIL_REPLY_TO` | Optional. Where replies to order emails go. |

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

## Shipping updates

When Printful ships a package it calls `/printful-webhook`. The store then marks the order `SHIPPED`, or `PARTIALLY_SHIPPED` while other packages are still to come, and shows the tracking link on the order. To turn this on, open the admin orders page and press "Turn on shipping updates". The Printful key needs the webhooks permission for that and order read access for the updates. Printful allows one webhook address per store, so this replaces any other.

Printful doesn't sign these calls. The server only uses one as a hint, and reads the order from Printful with its own key before changing anything. If that fails, Printful tries again for about 23 hours. After that, "Check shipping" on the order does the same by hand.

The address comes from `RENDER_EXTERNAL_URL`, which Render sets by itself.

## Products

Products come from Printful. `POST /api/admin/sync-printful` (the "Import from Printful" button on `/admin/products`) copies names, prices, sizes and pictures. It also fills in the clothing type when a product has none.

The type, collection, description and visibility belong to the store, and the import never overwrites them. A price set on `/admin/products` is kept too. Its costs come from `GET /api/admin/products/:id/costs`, an estimate from Printful's catalog prices. New products arrive hidden. Hidden products can't be opened, added to a bag or paid for. The allowed types and collections are in `src/utils/catalog.ts`. The frontend has a matching list of each.

`GET /products` accepts `type` and `collection`.

## Sets

A set offers two to four products together, such as a hoodie and sweatpants. The pieces stay normal products, so they are still sold on their own. Sets are made on `/admin/products` and start hidden. It is for sale only while every piece is. Each set has its own discount, 5% unless changed, which comes off each piece. Any complete set in the bag gets it, even when the pieces were added one by one. The shop shows only the lower price. Adding one puts each piece in the bag as its own line, and the order keeps the price paid for each.

## Order emails

Customers get one email when the order is paid and one for each package, sent through [Resend](https://resend.com) over HTTPS, because Render's free plan blocks SMTP. An email that fails is tried again every 15 minutes while the server is running, for up to three days. Emails for test payments go out only for orders placed while signed in as an admin.

## Contact form

Messages go to the address in `src/controllers/contact.controller.ts`, and replying to one answers the customer. The form sends at most 40 messages a day, so spam can't use up the daily limit it shares with order emails.

## Sales tax

Stripe Tax calculates sales tax, and it is off by default. Set `STRIPE_LIVE_TAX_ENABLED` to `true` for live payments and `STRIPE_TAX_ENABLED` to `true` for the sandbox. Before turning either on, set the business address and default product tax code under Tax in that Stripe mode, and add a registration for each state where the business is registered. Stripe adds no tax in places without a registration. If Stripe Tax isn't set up, checkout fails while the setting is on.

## Tests

See [test/README.md](test/README.md).

## Design studio

These admin-only routes only read from Printful, and neither returns the key.

- `GET /api/admin/printful/status` gives the stores the key can see, their type, and whether the key may create products. A value is null when Printful doesn't say. Listing stores needs the key's `stores_list` permission and creating products needs `sync_products`. Printful only accepts new products through its API in stores of type `native` (Manual orders / API).
- `GET /api/admin/printful/garments/:key` (the keys in `GARMENTS`, such as `tee` or `zip-hoodie`) gives a blank's colors, sizes, costs, print areas and garment pictures. It is kept in memory for an hour.

Creating a product from a design uses these admin-only routes:

- `POST /api/admin/studio/files` keeps a print file (a PNG) in the database. Printful downloads it from `/studio-files/<hash>.png`, which is public because Printful doesn't sign in. The file is deleted once Printful has its own copy.
- `POST /api/admin/studio/products` creates the product in Printful and a hidden copy in the shop. It checks sizes, sides, threads and file sizes against Printful's catalog first. The external id is a hash of the design, so sending the same design again returns the product it already has. It never places or confirms an order.
- `GET /api/admin/studio/products/:externalId` reports whether Printful has finished with the print files and copies its newest pictures into the shop.
- `GET /api/admin/studio/products?design=` lists the products made from one design.

Render sets `RENDER_EXTERNAL_URL`, which the file addresses need. Nothing here changes or deletes a product in Printful.
