import assert from "node:assert/strict";
import { it } from "node:test";

import { organizationMailDomain } from "./public-mail";

it("finds the registered domain of an organization and skips public mail providers", () => {
  for (const [email, domain] of [
    ["a@acme.com", "acme.com"], [" B@Mail.EU.Acme.co.uk ", "acme.co.uk"], ["s@stu.pku.edu.cn", "pku.edu.cn"],
    ["a@contoso.onmicrosoft.com", "contoso.onmicrosoft.com"], ["a@grouvi.online", "grouvi.online"],
    ["a@notgmail.com", "notgmail.com"], ["a@gmail.com.acme.io", "acme.io"],
  ] as const) assert.equal(organizationMailDomain(email), domain, email);
  for (const host of ["gmail.com", "Outlook.com", "icloud.com", "private.icloud.com", "privaterelay.appleid.com", "qq.com", "vip.qq.com", "163.com",
    "vip.163.com", "proton.me", "yahoo.co.jp", "docomo.ne.jp", "gmx.de", "mail.ru", "naver.com", "zoho.in", "student.gmail.com", "ms45.hinet.net",
    "vip.sina.com.cn", "team.test", "localhost", ""]) {
    assert.equal(organizationMailDomain("a@" + host), null, host);
  }
});
