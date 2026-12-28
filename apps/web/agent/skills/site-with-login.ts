import { BUILTIN_SKILLS } from "@waka/db";
import { defineDynamic, defineSkill } from "eve/skills";
import starter from "../../lib/generated/site-starter.json";
import { siteAccess } from "../lib/site-access";

export const siteSkill = defineSkill({
  description: BUILTIN_SKILLS[2].description,
  content: [
    "If access is unspecified, ask before first publication who may sign in. The team gets access through Doc sharing. For each invited client ask for an email and account label. Clients sharing an account share its rows.",
    "Use bash in a fresh local directory like /tmp/site, away from slow workspace mounts. Copy starter/ from this skill there for a new Site. For updates copy the directory returned by read_doc instead and keep the docId and version. Never print secrets or supply real credentials.",
    "Write Next.js 16 pages under app/, React 19 components and server actions in TypeScript. Use Tailwind 4. Keep sign-in, proxy, starter libraries, configuration, package and lockfile unchanged. No API routes or extra dependencies.",
    "Start every page and server action with const member = await requireMember() from @/lib/member, or requireTeam() for team-only operations. Read and write stored entries with await query`...` from @/lib/db, a tagged SQL template that runs as the signed-in person. To display live read-only data from a connected account, declare data sources on publish_site (set select.accountField to the field matching each client's account label so clients only see their own rows; omit accountField for team-only data) and call const { rows, updatedAt, stale, stopped } = await liveData('source_name') from @/lib/waka inside a Server Component. Always show a clear notice when stopped is true (updates paused because the account was disconnected) or when stale is true (showing last updatedAt timestamp), and never error on empty rows. Never change session settings. Take client account from member.account, never a request. Validate inputs with zod. Include the expected state in writes and use RETURNING to avoid repeat actions.",
    "Add migrations/002_name.sql onwards. Never edit applied migrations. Use CREATE TABLE, CREATE [UNIQUE] INDEX, CREATE TYPE AS ENUM, ALTER TABLE ADD COLUMN or ADD CONSTRAINT, ALTER TYPE ADD VALUE, INSERT or UPDATE. Add defaults for new columns. Every client-visible table needs account text NOT NULL. Other tables are team-only. Waka runs migrations on publication. Never run them in the sandbox.",
    "After a successful change worth reporting, call notifyWaka({ type, summary, link }) from @/lib/waka once. Use one sentence and a link to this Site. Keep private details out of shared chats.",
    "Run pnpm install --frozen-lockfile, pnpm exec tsc --noEmit and pnpm build locally in the sandbox. Export dummy values only for these checks: DATABASE_URL=postgresql://test:test@local.example.invalid/neondb, NEON_AUTH_BASE_URL=https://auth.example.invalid/neondb/auth, NEON_AUTH_COOKIE_SECRET=local-build-only-000000000000000000000. Do not start a dev server.",
    "Stage a clean copy of the source only, without node_modules, .next, .env files, next-env.d.ts, tsconfig.tsbuildinfo or symlinks. For a new Site pass its directory and title to publish_site. For updates to an existing Site, deploy to an isolated preview first with site_preview (action='create', docId, expectedVersion, changes) so the creator or a team admin can test against a separate preview database before going live, unless they explicitly ask to publish straight to live with publish_site. Return the preview link and offer to publish live (site_preview action='promote') or discard (site_preview action='discard') once checked. To go back to an earlier version use manage_doc restore instead of publishing old source again. Without manage_doc, send the person to the version history on the Docs page. Use site_data for queries, approved corrections or client access changes. Return the Site link.",
  ].join("\n\n"),
  files: Object.fromEntries(Object.entries(starter).map(([path, bytes]) => ["starter/" + path, Buffer.from(bytes, "base64")])),
});

export default defineDynamic(async ctx => await siteAccess(ctx) ? siteSkill : null);
