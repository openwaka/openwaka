import assert from "node:assert/strict";
import test from "node:test";

import { renderToStaticMarkup } from "react-dom/server";
import { SWRConfig } from "swr";

import { TeamsCard } from "@/components/teams-card";
import { LocaleProvider } from "@/lib/i18n";
import { orgResources } from "@/lib/org-data";

const member = (name: string, role: string) => ({ id: name, userId: name, role, createdAt: "", user: { name, email: `${name}@example.org` } });

test("a member who cannot connect an app is told which admins can, and can copy the page's link", () => {
  const show = (canManage: boolean, members: unknown[]) => renderToStaticMarkup(
    <SWRConfig value={{ fallback: { [orgResources.members("org-1").key]: { members } } }}>
      <LocaleProvider initialLocale="en">
        <TeamsCard orgId="org-1" retry={() => {}} connection={{ configured: true, connected: false, installed: false, canManage, chatUrl: null, connectedAt: null } as never} />
      </LocaleProvider>
    </SWRConfig>);
  const people = [member("Ana", "admin"), member("Bo", "member"), member("Cy", "admin"), member("Di", "admin"), member("Ed", "admin")];
  const told = show(false, people);
  assert.match(told, /Ask a team admin \(Ana, Cy, or Di\) to connect Microsoft Teams\./);
  assert.match(told, /Copy link/);
  assert.match(show(false, []), /Ask a team admin to connect Microsoft Teams\./, "without names the sentence still works");
  assert.doesNotMatch(show(true, people), /Ask a team admin|Copy link/);
});
