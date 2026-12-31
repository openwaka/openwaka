import assert from "node:assert/strict";
import { test } from "node:test";

import { inferApprovalLocale } from "./approval-copy";

test("reads the language of a Slack settings card under the name it was sent with", () => {
  for (const name of ["Setall", "Waka"]) {
    assert.equal(inferApprovalLocale(`Change how ${name} posts in #销售?`, "de"), "en");
    assert.equal(inferApprovalLocale(`修改 ${name} 在 #sales 的发送方式？`), "zh");
    assert.equal(inferApprovalLocale(`Mudar como a ${name} publica em #vendas?`), "pt-BR");
    assert.equal(inferApprovalLocale(`Ändern, wie ${name} in #vertrieb postet?`), "de");
    assert.equal(inferApprovalLocale(`Permitir que a ${name} entre neste canal do Slack?\n#vendas`), "pt-BR");
  }
});
