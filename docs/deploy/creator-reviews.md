# Creator Program operations

The opt-in page at `/creator-program` is public once enabled. The form reads session data only when opened. [GET and POST](../../apps/web/app/api/creator-program/route.ts) use the same installation's login cookie. Keep the page, login, chat and API on the same origin and set the correct `BETTER_AUTH_URL`. No identity is passed in the URL. In development without configuration, the form and chat use examples in memory and never call Lark or send a chat message. The live draft action can spend credits on one request for ideas. It does not grant credits or post to social accounts. See [web chat](../channels.md#web-chat).

## Enable on a private test deployment first

1. Confirm the [reward schedule](../../apps/web/components/landing/creator-program/post.ts), posting window, disclosure requirements and notice about sending review data to Lark. Keep the program off until these are approved. The standalone preview is for demonstration only.
2. Create an internal Lark app and a dedicated, restricted Base. Grant only the record search, create and attachment upload access it needs. Allow only authorized reviewers to view personal data. Use a separate app and Base for tests. Configure the [server environment](env.md), set `WAKA_CREATOR_ENABLED=1` and rebuild. Never put secrets in a public client variable, browser bundle, logs or PR.
3. Add the following writable fields using the **exact names** in the [adapter](../../apps/web/lib/api/creator-lark.ts). If importing the operations workbook, add text fields `用户邮箱`, `社媒账号`, `发布日期`, `90天历史`, `广告合作意向` and the attachment field `数据证明`. Set the field `数据证明链接` to text for private HTTPS links. Keep all identifiers and the post URL as text.

| Lark field type | Field names |
| --- | --- |
| Text | 申请编号, 用户 ID, 用户邮箱, Workspace ID, 团队名称, 平台帖子 ID, 帖子链接, 社媒账号, 发布日期 (YYYY-MM-DD), 90天历史, 广告合作意向, 数据证明链接 |
| Single select or text | 平台 (LinkedIn, X, Instagram, YouTube, TikTok), 处理状态 (initially 待审核) |
| Date with time | 提交时间 (epoch milliseconds) |
| Number | 申报观看或展示次数, 预估 Credits |
| Attachment | 数据证明 (JPG or PNG up to 3 MiB, MP4 up to 4 MB) |

4. Exercise one signed-in draft click in an empty private chat and an existing chat. Verify one request, no overlapping introduction, no replay after refresh and no publication. Check the same tab after email verification or provider login. A quick return with a new or sole team should start one request. With multiple teams the visitor checks the team and sends the prefill. Also test expired and copied links and a pending question.
5. Verify that the form shows the session email, auto-selects a single team, and requires a choice for multiple teams. Check a signed-out return, switched account and removed membership. Use separate test posts for a public count, screenshot, recording and restricted recording link. Check LinkedIn at 14,999 and 15,000. Verify the receipt matches the row and that an alternate URL for the same post cannot create another pending review. Simulate access denial before switching credentials. Add request limits for the submission endpoint at the deployment gateway. Restrict and periodically delete unneeded evidence, including uploads left behind by failed record creation.

## Review and recharge

- The [request validator](../../apps/web/lib/api/creator-program.ts) derives account, email, workspace name, post key and estimate on the server. A receipt means only that the Base confirmed a row. Neither viewing the form nor submitting it publishes a post, changes the active team or grants credits.
- Confirm who owns the post, a public post older than 90 days on the same account, the 30-day window, actual output, platform-specific disclosure and organic reach. Publication dates are local through day 30 inclusive. History and ownership are self-reported. Contact interest is optional and grants no ad rights.
- Check LinkedIn screenshots below 15,000 impressions and recordings from 15,000. Accept either an MP4 or a restricted HTTPS recording link. Treat links as untrusted. Require Instagram and TikTok analytics screenshots. Verify X and YouTube counts publicly or ask for a screenshot. Request corrections on the original record. Mark incomplete or ineligible claims as 待补充 or 已驳回.
- Manually count by publication month across pending, sponsored and ambassador posts. Allow at most two posts per user, two per platform account and four per workspace. Verify the original record on uncertain retries and mark duplicates 重复投稿.
- Search and a repeatable operation token reduce duplicates but do not provide a transactional ledger. Check the post ID, aliases and recharge records again. Verify current membership from the stored user ID and Workspace ID before crediting. Record the verified count and approved highest single tier. Do not pool or repeat grants.
- Move to `已通过，待充值`, assign a single operator and set `充值中，待核对` before using the existing balance admin flow. Reconcile uncertain outcomes first. Record the actual amount, operator, timestamp and recharge reference before marking `已到账`. Send any follow-up manually. This endpoint has no credit write, status sync or email automation.
