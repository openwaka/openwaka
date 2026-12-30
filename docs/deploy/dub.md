# Partner attribution with Dub

The [partner page](../../apps/web/app/(landing)/[locale]/experts/page.tsx) sends applications to Dub Partners. Referral tracking is separate. It follows a referred **customer** from a public page through signup and their first team to its payments. Applying for the program never creates a lead.

## Set up staging first

1. Switch to [Dub staging](https://dub.co/docs/testing). Create a staging partner and a conversion-enabled link to a **public page** such as `/pricing` or a product Docs article on the same host as sign-in. Dub Partners enables conversion tracking on its links by default. A direct link to the workbench, a document, an invitation or a login screen records no click.
2. Install the [Dub Stripe app](https://dub.co/docs/integrations/stripe) on the Stripe **test** account used by Setall. Connect it to that Dub staging workspace. Keep Setall's own Stripe webhook for credits and billing. Verify the app receives Checkout completions, paid invoices, refunds and disputes. Never forward the same payment to `/track/sale` separately.
3. Configure sale rewards for the program. Confirm the pilot dates, eligible plans and packs, 20% of qualifying net payments for 12 months from the first payment and the 60-day reversal policy with the program owner. On Dub's hosted application use the same example as Setall. A $50 monthly subscription plus $25 in top-ups earns $15 for that month, or $180 over 12 identical months.
   - Verify the Setall group's 30-day hold on each commission and the [program payout settings](https://dub.co/help/article/partner-payouts). Send the previous month's statement by the 10th. On the 15th, review and confirm payouts for available balances of at least $50. Smaller balances carry forward.
   - Test a month-end sale. A commission still on hold on the 15th must wait for a later payout even if the calculator shows $50 in accrued earnings.
4. Set the server secret `DUB_API_KEY` to a staging key (`dub_test_…`) that can track leads. Deferred lead tracking needs a Business plan or above. The opt-in smoke test also needs customer read access. Configure the secret for the web build and runtime. Never use a `NEXT_PUBLIC_` key. Set `WAKA_PARTNER_APPLICATION_URL` to the matching hosted form when testing applications. An explicitly empty or invalid URL disables attribution.
5. For direct `?via=partner-key` links, set `DUB_REFERRAL_DOMAIN` to the short hostname alone, allowlist the landing host in [Dub Tracking](https://app.dub.co/settings/tracking), and rebuild. Only the key and optional campaign tags (`utm_*`) are supported on these links. Ordinary redirects with `?dub_id=…` need no domain setting. The browser sends no lead or sale events.

## Verify the integration

- In a fresh browser, follow an actual staging partner link. Check the first-party `dub_id` cookie and the click in Dub Events. Test `?via=` separately if configured. A synthetic `?dub_id=test` only tests cookie capture. Use a new real click for each conversion test.
- Sign up. Check that Dub shows a customer whose external ID is the new user's ID, attached to the click, with no lead yet. Create the first team in the same browser. Check for exactly one `Sign Up` lead on that customer. Another login or team must create no second lead. For the automated staging test, supply a fresh `DUB_TEST_CLICK_ID` and the staging API key in the local environment, then run the command below. It creates a real staging customer and lead and reads the customer back. It does not charge a card.

  ```sh
  WAKA_REAL_DUB=1 pnpm --filter @waka/web with-test-db tsx --test --test-name-pattern="real lead in Dub staging" lib/auth/account-flow.test.ts
  ```

- In the browser team, complete a test subscription. Verify Checkout metadata `dubCustomerExternalId` is the creator's user ID, one sale per paid invoice, the correct partner and the net amount. Check a renewal, one-time and automatic top-ups, BRL/Pix if enabled, a partial refund and a dispute. Verify the commission in Dub for each, including any adjustments that require manual reconciliation. Replay a Stripe event and check for duplicates.
- After staging passes, use the live workspace, linked Stripe account, partner links, allowlisted production host and production server secret together. Rebuild and repeat the cookie check. To stop new attribution remove the key and redeploy. The Stripe app can still process previously attributed customers until disconnected in Dub.

## How it works and how to recover

The [referral script](../../apps/web/components/landing/dub-referral-script.tsx) loads the [Dub React SDK](https://dub.co/docs/sdks/client-side/installation-guides/react) on referral visits to the public pages and the product Docs. The last partner click within 90 days before signup wins.

Setall follows Dub's [deferred lead tracking](https://dub.co/docs/conversions/leads/deferred), so Dub keeps the click and Setall stores none:

1. **Signup.** The [Better Auth Dub plugin](https://better-auth.com/docs/plugins/dub) reads the cookie when it creates the account and expires it. Its [`customLeadTrack` hook](../../apps/web/lib/analytics/dub.ts) skips placeholder accounts and signups that start from a private invitation link, then sends a deferred lead keyed by the user ID with no name, email or avatar. Dub creates the customer and attaches the click without counting a lead. On success the response sets the HTTP-only `waka_dub_signup` cookie for 90 days.
2. **First team.** The first team created in a browser with that cookie decides the lead, and the cookie is expired after commit. When the team was the creator's first membership and won starter credits, Setall asks Dub to count the `Sign Up` lead for the same user after the response. A prior membership, a repeat starter identity or another browser does not qualify. Optional Dub account linking is unused, so `/dub/link` answers 404.
3. **Payments.** [Stripe Checkout](../../apps/web/lib/auth/stripe.ts) for that team sends the creator's user ID (the earliest member) as `dubCustomerExternalId`, even if a different admin pays. Stripe handles the ongoing customer mapping through the native Dub integration. A later team of the same person sends nothing, so it never moves that mapping.

Each Dub call times out after 2.5 seconds and is never retried. A failed deferred lead sets no cookie, so that signup stays unattributed. A failed qualification leaves the customer without a lead. There is no new schema and no local commission ledger. Deleting an account or team in Setall does not delete the customer in Dub.

Investigate `Dub deferred lead failed` and `Dub lead qualification failed` in server logs. Verify the workspace key, plan, permissions, click and dashboard events. If a lead is missing when the client paid, reconcile the specific user, team and Stripe invoice in Dub before approving payouts. Do not replay payments blindly. Independently reconcile email reservations (60 days), earlier email confirmation versus signup, existing customers, active sales prospects, self-referrals and previously paid reversals. These are partner operations decisions outside the SDK.
