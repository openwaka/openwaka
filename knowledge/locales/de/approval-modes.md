---
id: approval-modes
title: Freigabemodi
summary: Ein Admin legt fest, wann Waka vor Änderungen in verbundenen Konten fragt: Standard, Autonom, Streng oder Manuell. Was die Modi bedeuten und was immer eine Freigabe braucht.
source: 6ea0a5c7e89f
---

## Überblick

Der Freigabemodus ist eine Einstellung für das ganze Team. Er legt fest, wann Waka fragt, bevor es in einem verbundenen Konto handelt, etwa in einem Postfach, einem Kalender oder einem CRM. Er gilt für alle Tools, die niemand einzeln eingestellt hat, in bestehenden und in später verbundenen Konten.

| Modus | Läuft direkt | Fragt vorher |
| --- | --- | --- |
| **Standard** | Änderungen wie das Aktualisieren eines Datensatzes oder das Speichern eines Entwurfs | Senden, Einladen, Teilen, Veröffentlichen und Löschen |
| **Autonom** | Übliche Änderungen und auf Wunsch Nachrichten an Kollegen oder interne Kanäle sowie rückgängig zu machende Löschungen | Externe oder unbekannte Empfänger, endgültiges Löschen, unklare oder nicht beauftragte Aktionen und die unten genannten |
| **Streng** | Speichern eines Nachrichtenentwurfs | Jede andere Änderung |
| **Manuell** | Nichts | Jede Änderung, auch Entwürfe |

Lesen funktioniert in jedem Modus gleich. Ein Team, das nie einen Modus gewählt hat, nutzt Standard.

**Was immer eine Freigabe braucht.** Sofern das Tool nicht auf Auto steht, fragt Waka vor Zahlungsanforderungen, Zahlungseinzügen, Käufen, Erstattungen, Rechnungen, Steuerbelegen, Verträgen, Veröffentlichungen, dem Teilen und Änderungen von Zugriffsrechten. Das gilt auch für Kampagnen, Erwähnungen aller und den Versand an mindestens 10 Personen. Waka fragt, wenn die Aktion oder die Empfänger unklar sind, etwa bei gespeicherten Entwürfen, Antworten an alle, Listen, Gruppen oder Terminänderungen mit ungenannten Gästen.

## Verfügbarkeit und Voraussetzungen

Alle Mitglieder sehen den aktuellen Modus. Nur Admins können ihn ändern.

## Verwendung

- Öffnen Sie **Mitglieder**, dann **Einstellungen**, und wählen Sie einen **Freigabemodus**.
- Oder bitten Sie Waka im Chat: „Stell unser Team auf manuelle Freigabe um.“ Waka zeigt den bisherigen und den neuen Modus und ändert ihn nach Ihrer Freigabe.
- Jedes Mitglied kann fragen: „Welchen Freigabemodus nutzen wir?“
- Für eine Ausnahme öffnen Sie ein Konto unter Integrationen und setzen ein Tool unter **Tools** auf Auto, Fragen oder Aus. Siehe [verbundene Konten](connected-accounts.md).
- Um eine Aktion vorab zu prüfen, sagen Sie „Lass mich das zuerst freigeben“. Waka fragt dann in jedem Modus, auch bei einem Tool auf Auto.
- Mit **Standard** arbeitet Waka wieder wie zuvor.

Der neue Modus gilt ab der nächsten Anfrage.

## Grenzen

- Einzeln auf Auto, Fragen oder Aus gesetzte Tools behalten diese Einstellung in jedem Modus. Das gilt auch für Tools, die mit **Dieses Tool immer genehmigen** eingestellt wurden.
- Im Modus Manuell bieten Freigabekarten **Dieses Tool immer genehmigen** nicht mehr an. Kontoverwalter können ein Tool weiterhin unter **Tools** auf Auto setzen.
- [Automatisierungen](scheduled-tasks.md) führen aus, was keine Freigabe braucht. Eine geplante kann auch [vorab freigegebene Änderungen ausführen oder die Person, die sie erstellt hat, im privaten Chat fragen](automation-approvals.md). Alle anderen überspringen den Rest. Im Modus Manuell lässt sich nichts vorab freigeben, und eine Freigabe auf Nachfrage gilt einmal. Im Modus Autonom senden Automatisierungen von sich aus nicht mehr.
- Im Modus Standard erstellte Automatisierungen haben keine Freigabe für Änderungen, die dort keine brauchten. Wechselt Ihr Team in einen Modus, der danach fragt, fragen Läufe nach diesen Schritten oder überspringen sie, bis jemand sie freigibt oder das Tool auf Auto setzt.
- Auch im Modus Autonom brauchen E-Mails, Nachrichten und Einladungen an Externe Ihre Freigabe, selbst wenn Sie darum gebeten haben. Waka prüft Ihren Auftrag oder bei [Zielen](slack-goals.md) den genehmigten Plan und Ihre späteren Nachrichten. Kollegen und Webseiten können ihn nicht erweitern. Fällt die Prüfung aus, können nur gewöhnliche Nachrichten an bestätigte interne Empfänger in Ihrem Chat ohne Rückfrage rausgehen. Zielprüfungen warten auf Sie.
- Wenn der Grund für die Rückfrage feststeht, steht er auf der Karte. Nur Ihr Auftrag oder Ihre Bestätigung zählt, einschließlich der eindeutig nötigen Schritte. Bei Nachrichten müssen Inhalt und Empfänger dem Auftrag entsprechen.
- Jede Prüfung im Modus Autonom verbraucht eine kleine Menge [Credits](credits-and-billing.md), auch wenn Waka danach nachfragt.
- Wie im Modus Standard laufen im Modus Autonom [eigene MCP-Tools](custom-mcp-servers.md) mit Schreibschutz direkt, sofern sie nicht auch als destruktiv markiert sind. Autonom prüft die übrigen Tools.
- Autonom prüft auch, was Waka auf Ihren Wunsch selbst sendet oder ändert: Nachrichten und Antworten an Kollegen in Slack und [Teams](teams-other-rooms.md), [Änderungen an Slack-Kanälen](slack-channel-management.md) und ihren [Einstellungen](channel-slack.md), [Teameinstellungen und Teamanweisungen](change-settings-in-chat.md), Einladungen an Kollegen, das Umbenennen [verbundener Konten](connected-accounts.md) und ihr Teilen mit bestimmten Kollegen, das Umbenennen eines Docs und wer im Team es öffnen kann, [Social-Media-Entwürfe](social-media.md), neues [Werbematerial](ad-campaigns.md), das noch keine Anzeige nutzt, [Seitenbeobachtungen](watch-pages.md), Änderungen über [eigene APIs](custom-integrations.md) und das Fortsetzen oder Ändern von [Automatisierungen bei einem Ereignis](event-triggers.md). Skripte brauchen weiter eine Freigabe. Ersetzte Anweisungen zitiert Waka im Chat.
- Waka fragt weiterhin, bevor es mindestens 10 Personen in einem Kanal hinzufügt oder entfernt, ebenso viele Personen oder Externe einlädt, ein Konto mit dem ganzen Team teilt oder ein geteiltes Konto verlässt, eine Integration oder sich selbst für externe Kanäle öffnet, Teamkonten in Slack-Kanälen einschaltet, in allen Kanälen ohne Erwähnung antwortet, API-Rechte oder diesen Modus ändert, den Skill eines Kollegen veröffentlicht, eine Doc-Version wiederherstellt, ein öffentliches Doc ändert oder Live-Daten mehr Personen zeigt. Für das Veröffentlichen von Docs, Websites, andere Änderungen an Anzeigen und Social Media und kostenpflichtige Daten gelten weiter [eigene Freigaben](approvals.md).
- Mehrere Aktionen auf einer Karte, externe Kanäle und die erste Nutzung eines persönlichen Kontos in einem Slack-Thread brauchen weiterhin eine Freigabe, auch im Modus Autonom.
- Waka erkennt Teamadressen und Ihre bestätigte Firmendomain. Derselbe öffentliche E-Mail-Anbieter reicht nicht aus. Waka prüft Slack-Kanäle auf externe Freigaben und zählt jeden Kanal als ein Ziel. Gäste und Empfänger von Gruppen-E-Mails sind nicht immer sichtbar.

## Häufige Irrtümer

- „Im Modus Autonom fragt Waka nie.“ Vor den oben genannten Aktionen fragt Waka weiterhin.
- „Manuell setzt meine Tools auf Auto außer Kraft.“ Einzelne Einstellungen bleiben. Setzen Sie ein Tool auf den Standard zurück, damit es dem Modus folgt.
- „Mitglieder wählen ihren eigenen Modus.“ Es gibt einen Modus für das Team, und nur Admins ändern ihn.
