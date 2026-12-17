# Checkout integration test

Run from the repo root after npm install. Use a disposable checkout because Prisma generates a different client for SQLite. Never point the test at a remote database.

1. Run `node -e "const fs=require('fs'); fs.writeFileSync('prisma/test.prisma',fs.readFileSync('prisma/schema.prisma','utf8').replace('postgresql','sqlite')); fs.closeSync(fs.openSync('prisma/test.db','a')); "`
2. Set DATABASE_URL in this process only to file:./test.db and run `npx prisma db push --schema prisma/test.prisma`.
3. Run `npx tsc` and `node test/checkout.cjs`. Both vendor transports are stubbed. The first draft intentionally loses its response.
4. Restore the original shell environment and run `npm run build` to regenerate the PostgreSQL client.

The deployed checkout accepts test keys only. Subscribe the Stripe sandbox to checkout.session.completed at /stripe-webhook. Use the matching STRIPE_WEBHOOK_SECRET. Default fulfillment is SIMULATED. Only set PRINTFUL_TEST_MODE=draft with explicit authorization and a store-scoped token with order read/write access. That mode creates unconfirmed drafts in the actual Printful store. No confirmation calls are implemented. The shipping rate is a $5 test fixture.
