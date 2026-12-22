# Creator Program

The [public page](../../apps/web/app/(landing)/%5Blocale%5D/creator-program/page.tsx) is linked from Company in the shared website footer. Its only submission action opens a Lark form in a new tab. Browsing and estimating rewards work without signing in. The page does not start a chat, submit via a Waka API, or pass identity, team or calculator values to Lark.

The [sitemap](../../apps/web/app/sitemap.ts) includes all four public language versions. Each uses the shared canonical, language and social metadata, with a localized title, description and [share card](../../apps/web/i18n/share-cards.json). Keep the threshold and maximum in the descriptions in sync with the reward tiers.

When site analytics is enabled, use the existing public pageviews for each localized Creator Program path to count visits. A visit does not confirm a submission. Count actual submissions in Lark and use review status to count approvals. The website does not receive the form responses.

The posting guide links to [confirmed official profiles](../../apps/web/lib/social-profiles.ts) for the selected platform. Check that the creator selected the right partner, included `#openwaka` and disclosed the possible credits in the language of the post. A brand hashtag alone does not disclose the incentive. The Social account field in Lark is for the creator’s own account. Do not treat a similarly named account as a verified partner.

## Configure the form

1. In a restricted Lark Base, create a form view. Give outside visitors only the link for filling it out. Keep the grid, response summaries and review fields private. Use a separate test form for staging.
2. Ask for the Waka account email (required email field), platform, creator handle, public post URL, publication date and organic view count (impressions for LinkedIn). Use a required confirmation covering authorship, eligibility and disclosure. Ask the author to redact private details.
3. Ask for analytics screenshots on Instagram and TikTok. On LinkedIn, request a screenshot below 15,000 impressions or a screen recording at and above 15,000. Accept a link accessible to reviewers if anonymous uploads are unavailable. Review public counts on X and YouTube.
4. Set `WAKA_CREATOR_FORM_URL` in the deployment settings before building the site. Use the exact public HTTPS response link from your approved Lark tenant. Verify its host and form in a signed-out browser. The [URL check](../../apps/web/lib/creator-form.ts) checks the public response path and rejects credentials, query strings and fragments. The operator must verify the host. Never use a Base management link or a personalized prefill. An unset, blank or invalid setting keeps the page visible with submissions closed.
5. Check a signed-out desktop and phone can open the form, submit a test response and see no other responses. Check the response and attachments in the test Base, then confirm the live form, [tiers](../../apps/web/components/landing/creator-program/post.ts), brand handles, permissions and retention policy before launching.

## Review and issue credits

Keep submission time, status, verified reach, credits actually issued, credit date, reviewer and review notes in internal columns only. Treat all form data as self-reported. Confirm ownership and team membership against the account before granting credits. If the account belongs to several teams, confirm the receiving team with the account holder via their verified email before issuing credits.

Compare the platform and original post link against prior submissions, ignoring tracking parameters. Check organic reach, posting date, account history, disclosure and monthly limits. Apply the highest eligible single tier and verify the credit history before manually crediting the confirmed workspace. Record the amount actually issued and the credit date. The form cannot grant credits or confirm a payout.
