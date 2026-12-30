import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { emailLocale, pickLocale, requestLocale } from "@/lib/locale";

describe("pickLocale", () => {
  it("prefers the saved cookie over the browser", () => {
    assert.equal(pickLocale("en", "zh-CN,zh;q=0.9"), "en");
    assert.equal(pickLocale("zh", "en-US,en;q=0.9"), "zh");
  });

  it("ignores an unknown saved value", () => {
    assert.equal(pickLocale("fr", "zh-CN"), "zh");
  });

  it("follows Accept-Language by quality", () => {
    assert.equal(pickLocale(undefined, "en;q=0.5,zh-TW;q=0.8"), "zh");
    assert.equal(pickLocale(undefined, "de-DE,en;q=0.7,zh;q=0.3"), "de");
    assert.equal(pickLocale(undefined, "ja-JP,en;q=0.7,zh;q=0.3"), "en");
  });

  it("falls back to English", () => {
    assert.equal(pickLocale(undefined, null), "en");
    assert.equal(pickLocale(undefined, "ja-JP,fr;q=0.8"), "en");
  });
});

describe("requestLocale", () => {
  it("reads the waka_locale cookie first, then Accept-Language", () => {
    assert.equal(requestLocale(new Headers({ cookie: "a=1; waka_locale=zh; b=2", "accept-language": "en-US" })), "zh");
    assert.equal(requestLocale(new Headers({ cookie: "waka_locale=fr", "accept-language": "zh-CN" })), "zh");
    assert.equal(requestLocale(new Headers({ cookie: "xwaka_locale=zh", "accept-language": "en" })), "en");
  });

  it("has no answer without headers or a recognisable language", () => {
    assert.equal(requestLocale(undefined), null);
    assert.equal(requestLocale(new Headers()), null);
    assert.equal(requestLocale(new Headers({ "accept-language": "ja-JP" })), null);
  });
});

describe("emailLocale", () => {
  it("takes the first supported candidate and falls back to English", () => {
    assert.equal(emailLocale(null, undefined, "zh", "en"), "zh");
    assert.equal(emailLocale("fr", "en"), "en");
    assert.equal(emailLocale(null, ""), "en");
    assert.equal(emailLocale(), "en");
  });
});

import { DICTIONARY } from "@/lib/i18n";
import { LOCALES, isLocale } from "@/lib/locale";
import { accountLocalePlan } from "@/lib/account-locale";
import { docsErrorText, DocsRequestError } from "@/lib/docs-client";
import { docInlineFailure } from "@/lib/api/docs-api";
import { skillErrorText } from "@/lib/skill-error-text";
import { validateSkillFile } from "@waka/db";
import { readSkillUpload } from "@/lib/api/skill-upload";
import { dayFormatter } from "@/components/reminder-calendar";
import { describeSchedule } from "@/lib/api/reminder-view-model";

describe("Brazilian Portuguese", () => {
  it("uses browser quality, rejects language lookalikes and preserves explicit preferences", () => {
    assert.equal(pickLocale(undefined, "pt-BR,pt;q=0.9,en;q=0.8"), "pt-BR");
    assert.equal(pickLocale(undefined, "en;q=0.5,pt-PT;q=0.9"), "pt-BR");
    assert.equal(pickLocale(undefined, "pt;q=0,en;q=0.5"), "en");
    assert.equal(pickLocale(undefined, "ptfake"), "en");
    assert.equal(pickLocale("zh", "pt-BR"), "zh");
    assert.equal(pickLocale("pt-BR", "en"), "pt-BR");
    assert.equal(isLocale("pt-BR"), true);
    assert.equal(isLocale("pt"), false);
    assert.equal(requestLocale(new Headers({ cookie: "waka_locale=pt-BR", "accept-language": "zh" })), "pt-BR");
    assert.equal(emailLocale(null, "pt-BR", "en"), "pt-BR");
    assert.deepEqual(accountLocalePlan("pt-BR", "en"), { adopt: "pt-BR", report: null });
    assert.deepEqual(accountLocalePlan(null, "pt-BR"), { adopt: null, report: "pt-BR" });
  });

  it("supplies every dictionary key and preserves interpolation placeholders", () => {
    const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
    for (const locale of LOCALES) {
      const dict = DICTIONARY[locale];
      assert.deepEqual(Object.keys(dict).sort(), Object.keys(DICTIONARY.en).sort(), locale);
      for (const key of Object.keys(DICTIONARY.en) as (keyof typeof DICTIONARY.en)[]) {
        assert.ok(dict[key].trim(), `${locale}.${key}`);
        assert.deepEqual(placeholders(dict[key]), placeholders(DICTIONARY.en[key]), `${locale}.${key}`);
      }
    }
    assert.equal(DICTIONARY["pt-BR"].navDocs, "Documentos");
  });

  it("localizes schedule and relative-time labels without changing the scheduled wall clock", () => {
    assert.match(dayFormatter("pt-BR", "UTC").format(new Date("2026-05-04T12:00:00Z")), /04\/05$/);
    assert.equal(describeSchedule({ kind: "weekly", time: "09:00", weekdays: [1, 2, 3, 4, 5] }, "pt-BR"), "De segunda a sexta às 09:00");
  });

  it("preserves tool arrays on import and describes the two supported formats", async () => {
    const header = "---\nname: example\ndescription: Find a record.\nallowed-tools: ";
    const content = header + '["Read", "Bash(curl *)"]\n---\nBody';
    const bytes = new TextEncoder().encode(content);
    const upload = await readSkillUpload({ files: [{ path: "SKILL.md", size: bytes.length, read: async () => bytes }] });
    assert.ok(upload.ok);
    assert.equal(new TextDecoder().decode(upload.upload.files[0].bytes), content);
    const invalid = validateSkillFile(header + "[12]\n---\nBody", "example");
    assert.ok(!invalid.ok);
    assert.match(skillErrorText(invalid.reason, "zh"), /字符串数组/);
    assert.match(skillErrorText(invalid.reason, "pt-BR"), /lista de textos/);
    assert.match(skillErrorText(invalid.reason, "de"), /Liste von Zeichenketten/);
  });

  it("translates actual skill validator and upload refusals", async () => {
    const invalid = validateSkillFile("---\nname: example\n---\nBody", "example");
    assert.equal(invalid.ok, false);
    if (!invalid.ok) {
      assert.equal(skillErrorText(invalid.reason, "pt-BR"), "Falta o campo description nos metadados.");
      assert.equal(skillErrorText(invalid.reason, "zh"), "元信息中缺少 description。");
      assert.equal(skillErrorText(invalid.reason, "de"), "Das Feld description fehlt in den Metadaten.");
    }
    const upload = await readSkillUpload({ files: [{ path: "notes.txt", size: 1, read: async () => new Uint8Array([1]) }] });
    assert.equal(upload.ok, false);
    if (!upload.ok) {
      assert.match(skillErrorText(upload.reason, "pt-BR"), /Falta SKILL.md/);
      assert.match(skillErrorText(upload.reason, "de"), /SKILL\.md fehlt/);
    }
    assert.equal(skillErrorText("data.bin is larger than 1MB", "pt-BR"), "data.bin ultrapassa o limite de 1MB.");
    assert.equal(skillErrorText("data.bin is larger than 1MB", "de"), "data.bin überschreitet das Limit von 1MB.");
    assert.match(skillErrorText("unexpected parser error", "de"), /Ungültiges Dateiformat/);
  });

  it("localizes Docs access and network errors without exposing server details", async () => {
    assert.match(docsErrorText(new DocsRequestError(403, "secret"), "pt-BR"), /Verifique sua conta e equipe/);
    assert.match(docsErrorText(new Error("secret"), "pt-BR"), /resultado não foi confirmado/);
    for (const locale of LOCALES) {
      const html = await docInlineFailure(new Error("secret"), { docId: "test", version: 2 }, locale).text();
      assert.doesNotMatch(html, /secret/);
      assert.match(html, /version%3D2/);
      if (locale === "zh") { assert.match(html, /文档暂时无法显示/); assert.doesNotMatch(html, /Document unavailable|Sign in/); }
      if (locale === "pt-BR") { assert.match(html, /lang="pt-BR"/); assert.match(html, /Documento indisponível/); }
    }
  });
});
