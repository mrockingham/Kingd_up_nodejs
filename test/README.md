# Checkout integration test

Run from the repo root after npm install. Use a disposable checkout because Prisma generates a different client for SQLite. Never point the test at a remote database.

1. Run `node -e "const fs=require('fs'); fs.writeFileSync('prisma/test.prisma',fs.readFileSync('prisma/schema.prisma','utf8').replace('postgresql','sqlite')); fs.closeSync(fs.openSync('prisma/test.db','a')); "`
2. Set DATABASE_URL in this process only to file:./test.db and run `npx prisma db push --schema prisma/test.prisma`.
3. Run `npx tsc` and `node test/checkout.cjs`. Both vendor transports are stubbed. The first draft intentionally loses its response.
4. Restore the original shell environment and run `npm run build` to regenerate the PostgreSQL client.

The deployed checkout accepts test keys only. Subscribe the Stripe sandbox to checkout.session.completed at /stripe-webhook. Use the matching STRIPE_WEBHOOK_SECRET. Default fulfillment is SIMULATED. For an explicitly approved sandbox draft, set PRINTFUL_DRAFT_TEST_ORDER_ID to one existing simulated test order number (digits only) using the fixture email kingdup-test@example.com. On startup the server checks Stripe again and verifies the draft by external ID and items. This requires Printful order read/write access. Clear the variable after verification. No production confirmation calls exist. The shipping rate is a $5 test fixture.
