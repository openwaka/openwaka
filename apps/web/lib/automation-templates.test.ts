import assert from "node:assert/strict";
import { test } from "node:test";
import { automationCategories, automationTools, filterAutomationTemplates, getAutomationTemplate, listAutomationTemplates, localizeAutomationTemplate } from "./automation-templates";
import { LOCALES } from "./locale";

test("every locale has the same complete catalog and a guided prompt for the correct audience", () => {
  const catalog = listAutomationTemplates();
  assert.ok(catalog.length >= 12 && catalog.length <= 15);
  assert.equal(new Set(catalog.map(item => item.id)).size, catalog.length);
  assert.deepEqual(new Set(catalog.map(item => item.category)), new Set(automationCategories));
  for (const item of catalog) {
    assert.match(item.id, /^[a-z]+(?:-[a-z]+)*$/);
    assert.ok(item.recommendedTools.every(tool => Object.hasOwn(automationTools, tool)));
    const variants = LOCALES.map(locale => {
      const localized = localizeAutomationTemplate(getAutomationTemplate(item.id)!, locale);
      assert.deepEqual(localized.recommendedTools, item.recommendedTools);
      assert.equal(localized.scope, item.scope);
      assert.equal(localized.category, item.category);
      assert.ok(localized.whatItDoes.length >= 2);
      for (const text of [localized.title, localized.description, localized.suggestedCadence, ...localized.whatItDoes]) {
        assert.ok(text.trim() && localized.setupPrompt.includes(text));
      }
      assert.match(localized.setupPrompt, /schedule_task/);
      assert.ok(localized.setupPrompt.includes(item.scope === "team" ? '"org"' : '"personal"'));
      return localized;
    });
    for (const key of ["title", "summary", "description", "setupPrompt", "suggestedCadence"] as const) {
      assert.equal(new Set(variants.map(variant => variant[key])).size, LOCALES.length, item.id + " " + key);
    }
  }
  assert.equal(getAutomationTemplate("missing"), undefined);
});

test("search combines localized text, service names and categories without changing the catalog", () => {
  const items = listAutomationTemplates("zh");
  assert.deepEqual(filterAutomationTemplates(items, "  GmAIL ", "personal").map(item => item.id), ["morning-inbox-triage", "meeting-follow-ups"]);
  assert.equal(filterAutomationTemplates(items, "竞品")[0].id, "weekly-market-watch");
  assert.equal(filterAutomationTemplates(items, "GitHub", "personal").length, 0);
  assert.deepEqual(filterAutomationTemplates(items, ""), items);
});
