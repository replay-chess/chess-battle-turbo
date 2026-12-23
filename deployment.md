
```
docker build --no-cache \
  -f apps/web/Dockerfile \
  -t replay-chess-web:latest \
  --build-arg DATABASE_URL="$DATABASE_URL" \
  --build-arg CLERK_SECRET_KEY="$CLERK_SECRET_KEY" \
  --build-arg NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY="$NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY" \
  --build-arg NEXT_PUBLIC_WEBSOCKET_URL="$NEXT_PUBLIC_WEBSOCKET_URL" \
  .
  ```


```
docker run -p 3000:3000 replay-chess-web:latest
```

## Billing rollout

Payments run through Polar (merchant of record) behind the provider-neutral module in `apps/web/lib/billing/`. Roll the paywall out in this order so no one is locked out while pieces are still missing. Every step is safe to leave in place overnight. Operations after launch (webhook, refunds, secret rotation, API version bumps, outages): `docs/runbooks/billing.md`.

1. **Apply the migrations.** The billing columns are additive. Run `pnpm --filter web prisma:migrate:deploy` against the target database. Never `prisma db push`, and never `prisma migrate dev` on a shared database.
2. **Configure the organization and create the products.** In the Polar organization (sandbox for dev, production for prod): default tax behaviour `inclusive` (prices include tax), benefit revocation grace period 7 days. Run `pnpm --filter web tsx scripts/billing/polar-setup.ts`; it prints `POLAR_PRODUCT_ID_MONTHLY`, `POLAR_PRODUCT_ID_YEARLY` and `POLAR_PRODUCT_ID_LIFETIME` ($5/month, $50/year, $200 once). Set those, `POLAR_ACCESS_TOKEN` (an organization access token with the minimal scopes), `POLAR_SERVER` (`production` only on the production deployment, `sandbox` everywhere else) and `BILLING_RETURN_ORIGIN` on the web deployment.
3. **Register the webhook.** Point a Polar webhook endpoint (format `raw`, API version `2027-01`) at `https://<host>/api/webhook/billing` with the subscription, order, refund, dispute and checkout events, and set its secret as `POLAR_WEBHOOK_SECRET`.
4. **Deploy with `BILLING_PAYWALL=off`.** Checkout, the webhook, activation and `POST /api/billing/refresh` all work while the gate stays open, so existing players are unaffected.
5. **Verify with a test account.** Buy each product from `/pricing` (sandbox card `4242 4242 4242 4242`), wait for `/checkout/activating` to finish, then confirm in the membership card that the plan is active (lifetime: "Lifetime · paid once").
6. **Flip the paywall on.** Set `BILLING_PAYWALL=on` (or remove the variable) and redeploy. Unsubscribed users now receive `402 subscription_required` from game-starting routes and are sent to `/pricing?reason=required`.

To roll back, set `BILLING_PAYWALL=off` and redeploy; no schema or data change is needed.

## WebSocket authentication rollout

The web app issues short-lived HMAC tokens from `GET /api/socket-token` (signed with `INTERNAL_API_SECRET`) and sends them in the Socket.IO handshake. The socket server verifies them in `apps/web-socket/utils/socketAuth.ts`.

Roll out in this order so no live game breaks:

1. Deploy the socket server with `SOCKET_AUTH_REQUIRED=false` (default). It verifies tokens when present, logs sockets that connect without one, and rejects a `join_game` whose `userReferenceId` does not match a presented token.
2. Deploy the web app, which starts sending tokens.
3. Watch the socket server logs until no tokenless sockets appear, then set `SOCKET_AUTH_REQUIRED=true` and restart. From then on unauthenticated sockets are rejected at the handshake.

`INTERNAL_API_SECRET` must be identical on both services.
