# Kingd_up_nodejs

## Admin API

All `/api/admin/*` routes require `Authorization: Bearer <token>` and an admin user.
Set a long, random `JWT_SECRET` in every environment before deploying; do not rely
on the development fallback in the current authentication middleware.

- `GET /api/admin/account` - current admin's safe profile
- `GET /api/admin/users` - list admin names/emails (never password hashes)
- `GET /api/admin/health` - combined API, database, and Printful connectivity
- `GET /api/admin/printful/status` - read-only Printful token/store check
- `GET /api/admin/stripe/status` - read-only Stripe account/test-mode check
- `GET /api/admin/orders` - list orders
- `PUT /api/admin/orders/:orderId` - update an order status
- `POST /api/admin/sync-printful` - synchronize Printful products
- `GET /debug/printful/product/:id` - inspect one sync product (admin only)
- `GET /debug/printful/variant/:id` - inspect one catalog variant (admin only)

Authentication routes:

- `POST /auth/login` - body: `{ "email": "...", "password": "..." }`
- `GET /auth/me` - validate a token and return its user
- `PUT /auth/password` - authenticated password change; body contains
  `currentPassword` and a `newPassword` of at least 12 characters

Passwords are one-way hashes and cannot be displayed. For local account recovery:

```powershell
npm run admin:list
$env:ADMIN_EMAIL='admin@example.com'
$env:ADMIN_NEW_PASSWORD='a-new-password-with-12-or-more-characters'
npm run admin:reset-password
```

Remove those two temporary environment variables from the terminal after use.

## Checkout and shipping

- `POST /checkout/shipping-rates` - body contains `cartId` and `recipient`; returns
  live Printful shipping methods and amounts.
- `POST /checkout/create-checkout-session` - body contains `cartId`, the selected
  `shippingRateId`, and the same `recipient`. The backend re-fetches the live rate,
  calculates merchandise prices from the database, and creates Stripe Checkout.
- Orders are created only from a signature-verified Stripe webhook. The legacy
  browser-controlled `POST /orders` creation route is intentionally disabled.

`recipient` shape:

```json
{
  "name": "Customer Name",
  "email": "customer@example.com",
  "phone": "+15555555555",
  "address1": "123 Main St",
  "address2": "Apt 4",
  "city": "New York",
  "stateCode": "NY",
  "countryCode": "US",
  "zip": "10001"
}
```

Keep `PRINTFUL_CONFIRM_ORDERS=false` during Stripe testing. Setting it to `true`
causes paid orders to be submitted to Printful for fulfillment and may charge the
Printful billing method.
