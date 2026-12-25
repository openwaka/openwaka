import assert from "node:assert/strict";
import { test } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { renderToStaticMarkup } from "react-dom/server";

import { ConnectRequestView, type ConnectRequest } from "@/app/(app)/connect/connect-view";
import { DICTIONARY, LocaleProvider } from "@/lib/i18n";
import { LOCALES } from "@/lib/locale";

const request: ConnectRequest = {
  token: "token", kind: "connector", scope: "personal", chooseScope: true, memberName: "Mia", orgName: "Acme", serviceName: "Linear",
  iconUrl: null, account: null, usable: [], takenNames: [], mode: "oauth", adminRequired: false,
};

test("a link from a Slack channel says above its sign-in button that everyone there sees the results", () => {
  for (const initialLocale of LOCALES) {
    const copy = DICTIONARY[initialLocale];
    const render = (fields: Partial<ConnectRequest>) => renderToStaticMarkup(
      <AppRouterContext.Provider value={null}>
        <LocaleProvider initialLocale={initialLocale}><ConnectRequestView request={{ ...request, ...fields }} /></LocaleProvider>
      </AppRouterContext.Provider>,
    );
    const html = render({ inRoom: true });
    const notice = html.indexOf(copy.connectRoomResults);
    assert.ok(notice > html.indexOf(`name="scope"`) && notice < html.indexOf(`type="submit"`), initialLocale);
    assert.ok(render({ inRoom: true, chooseScope: false }).includes(copy.connectRoomResults));
    assert.ok(!render({}).includes(copy.connectRoomResults));
  }
});
