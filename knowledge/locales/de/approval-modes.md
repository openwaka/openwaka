---
id: approval-modes
title: Wann Setall zuerst fragt
summary: Was Setall sofort erledigt, was auf Ihre Freigabe wartet und was Auto, Fragen und Aus bei jedem Tool eines verbundenen Kontos ändern.
---

## Überblick

In verbundenen Apps erledigt Setall alltägliche Arbeit, sobald Sie darum bitten. Vor riskanten Schritten zeigt es eine Karte. Das ist in jedem Team gleich.

| Worum Sie bitten | Was Setall tut |
| --- | --- |
| Lesen | Erledigt es |
| Gewöhnliche Änderungen, etwa einen Datensatz aktualisieren oder einen Entwurf speichern | Erledigt es, außer wenn es Externe erreichen, Geld bewegen oder etwas veröffentlichen könnte |
| Nachrichten an Kollegen und Löschen, das sich rückgängig machen lässt | Erledigt es, wenn Sie genau darum gebeten haben |
| Nachrichten an Externe oder an jemanden, den Setall nicht zuordnen kann | Fragt zuerst |
| Zahlungen, Käufe, Erstattungen, Rechnungen, Steuerbelege und Verträge | Fragt zuerst |
| Veröffentlichen, Kampagnen, Teilen oder Zugriffsrechte ändern | Fragt zuerst |
| Endgültiges Löschen | Fragt zuerst |
| Alle erwähnen oder mindestens 10 Personen erreichen | Fragt zuerst |

Für jedes Tool eines verbundenen Kontos können Sie das ändern:

- **Auto**: Setall nutzt das Tool, wenn Sie darum bitten, auch für eine Zahlung oder eine Nachricht an Kunden. Ist nicht sicher, dass Sie genau darum gebeten haben, zeigt es eine Karte.
- **Fragen**: Setall fragt jedes Mal, sogar vor dem Lesen.
- **Aus**: Niemand kann das Tool nutzen.

Die Tool-Einstellungen eines Kontos sehen Sie, wenn Sie es unter Integrationen öffnen und **Tools** wählen oder Setall fragen. Team-Admins können sie dort ändern oder zurücksetzen, im Chat nach Prüfung der Karte. Aus sperrt die Aktion. Fragen verlangt auch beim Lesen eine Freigabe. Bei Auto fragt Setall vor einer Änderung, wenn sich Ihr Auftrag nicht bestätigen lässt. Änderungen, die nur Admins vornehmen dürfen, erfordern immer eine Kartenfreigabe durch einen Admin. Automatisierungen dürfen nur lesen.

Für [eigene MCP-Server](custom-mcp-servers.md) legt bei Team-Servern ein Admin und bei persönlichen Servern der Eigentümer sie für jedes Tool genauso fest.

## Verfügbarkeit und Voraussetzungen

Wer ein Konto nutzen darf, sieht die Einstellungen seiner Tools. Ändern können sie nur die Personen, die [das Konto verwalten](connected-accounts.md).

## Verwendung

- Öffnen Sie **Integrationen**, wählen Sie ein Konto und öffnen Sie **Tools**. Wählen Sie **Auto**, **Fragen** oder **Aus**. **Standard wiederherstellen** kehrt zur Tabelle oben zurück.
- Oder wählen Sie auf einer Karte **Dieses Tool immer genehmigen**. Damit steht das Tool auf diesem Konto auf Auto.
- Oder bitten Sie im Chat: „Schalte Erstattungen in unserem Shop-Konto aus.“ Setall zeigt die Änderung und führt sie nach Ihrer Freigabe aus.
- Um eine Aktion vorab zu prüfen, sagen Sie „Lass mich das zuerst freigeben“. Setall fragt dann, auch bei einem Tool auf Auto.
- Prüfen Sie vor einer E-Mail-Antwort Empfänger, Betreff (falls vorhanden) und Text. Bei einer Einladung über Google Kalender zeigt die Karte Kalender, Uhrzeit und den Empfängerkreis der Benachrichtigung. Das können auch nur Gäste sein, die Google Kalender nicht nutzen.

## Grenzen

- Nur Ihre eigenen Worte oder Ihre Bestätigung zählen, bei [Zielen](slack-goals.md) der genehmigte Plan und Ihre späteren Nachrichten. Kollegen, Webseiten und Dateien können nicht für Sie freigeben. Wer um ein Ergebnis bittet, meint auch die eindeutig nötigen Schritte. Bei Nachrichten müssen Inhalt und Empfänger dem Auftrag entsprechen.
- Wenn der Grund für die Rückfrage feststeht, steht er auf der Karte.
- Setall erkennt Teamadressen und Ihre bestätigte Firmendomain. Derselbe öffentliche E-Mail-Anbieter macht niemanden zum Kollegen. Setall sieht nicht, wer eine Gruppen-E-Mail erhält, und fragt deshalb. Das gilt auch für gespeicherte Entwürfe, Antworten an alle, Listen und Terminänderungen, die nicht zuzuordnende Gäste benachrichtigen.
- [Automatisierungen](scheduled-tasks.md) lesen, machen gewöhnliche Änderungen ohne Rückfrage und nutzen Tools auf Auto. Für alles andere braucht eine geplante Automatisierung einen Schritt, den Sie [vorab freigegeben haben, oder sie fragt die Person, die sie erstellt hat](automation-approvals.md). Alle anderen überspringen ihn.
- Kann Setall Ihren Auftrag gerade nicht prüfen, laufen gewöhnliche Änderungen und Nachrichten an Kollegen in Ihrem eigenen Chat trotzdem. Alles andere zeigt eine Karte. Manche selbst betriebenen Installationen haben diese Prüfung nicht. Dort laufen Tools verbundener Apps auf Auto direkt. Änderungen an Anzeigen und Social-Media-Konten erfordern weiterhin eine Freigabe.
- Jede Prüfung verbraucht eine kleine Menge [Credits](credits-and-billing.md), auch wenn Setall danach nachfragt.
- Mehrere Aktionen auf einer Karte, externe Kanäle und die erste Nutzung eines persönlichen Kontos in einem Slack-Thread brauchen immer eine Freigabe.
- [Eigene APIs](custom-integrations.md) haben diese Einstellungen für jede Methode. Für [eigene MCP-Tools](custom-mcp-servers.md) ohne Einstellung gilt die Kennzeichnung des Servers.

**Was Setall selbst sendet oder ändert.** Wenn Sie darum bitten, brauchen diese Dinge keine Karte: Nachrichten an Kollegen in Slack und [Teams](teams-other-rooms.md), [Änderungen an Slack-Kanälen](slack-channel-management.md), [Teameinstellungen und Teamanweisungen](change-settings-in-chat.md), Namen von Konten und Docs, [Social-Media-Entwürfe](social-media.md) und [Seitenbeobachtungen](watch-pages.md). Hier fragt Setall immer:

- kostenpflichtige Daten über Ihrem Limit
- Externen etwas zeigen oder zur Nutzung öffnen, etwa ein öffentliches Doc oder eine Integration in einem externen Kanal
- ändern, was ein Tool tun darf
- mindestens 10 Personen in einem Kanal hinzufügen oder entfernen, ein Konto mit dem ganzen Team teilen oder eine Doc-Version wiederherstellen

Die vollständige Liste und wie Sie auf eine Karte antworten, steht unter [Freigaben](approvals.md).

## Häufige Irrtümer

- „Auf Auto fragt Setall nie.“ Setall fragt weiterhin, wenn Sie nicht genau um diese Aktion gebeten haben.
- „Ein Admin legt das einmal für das ganze Team fest.“ Es gibt keine Einstellung für das ganze Team. Wer ein Konto verwaltet, wählt sie für jedes Tool.
- „Mit Auto handelt Setall eigenmächtig.“ Im Chat nutzt es ein Tool nur, wenn Sie darum bitten. Automatisierungen nutzen es nur für das, was in ihrer Anweisung steht.
