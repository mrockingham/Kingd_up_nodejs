# Backend tests

Run from the repo root after npm install. Use a disposable checkout because Prisma generates a different client for SQLite. Never point the test at a remote database.

1. Run `node -e "const fs=require('fs'); fs.writeFileSync('prisma/test.prisma',fs.readFileSync('prisma/schema.prisma','utf8').replace('postgresql','sqlite')); fs.closeSync(fs.openSync('prisma/test.db','a')); "`
2. Set DATABASE_URL in this process only to file:./test.db and run `npx prisma db push --schema prisma/test.prisma`.
3. Run `npx tsc` and `node --test --test-concurrency=1 test/*.cjs`. Stripe, Printful and Resend are stubbed in every file: `checkout.cjs` covers sandbox checkout, `live-checkout.cjs` covers live mode, `access.cjs` covers cart and order access and the catalog sync, `shipping.cjs` covers shipping updates and order emails, `products.cjs` covers types, collections and hidden products, `sets.cjs` covers sets, `contact.cjs` covers the contact form, `printful-catalog.cjs` covers the design studio's read-only Printful routes, and `studio-publish.cjs` covers creating products from the studio.
4. Restore the original shell environment and run `npm run build` to regenerate the PostgreSQL client.

## Sandbox checkout

This is the default. Subscribe the Stripe sandbox to checkout.session.completed at /stripe-webhook and use the matching STRIPE_WEBHOOK_SECRET. Default fulfillment is SIMULATED. For an explicitly approved sandbox draft, set PRINTFUL_DRAFT_TEST_ORDER_ID to one existing simulated test order number (digits only) using the fixture email kingdup-test@example.com. On startup the server checks Stripe again and verifies the draft by external ID and items. This requires Printful order read/write access. Clear the variable after verification. A sandbox payment is never confirmed in Printful. Shipping is a real Printful quote.

See the root README for live checkout.
