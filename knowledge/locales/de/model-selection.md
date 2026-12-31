---
id: model-selection
title: Das Antwortmodell wählen
summary: Wählen Sie Ihr Modell, legen Sie Standards für das Team und Slack-Kanäle fest oder nutzen Sie !fast und !deep für eine einzelne Antwort oder eine geplante Automatisierung.
---

## Überblick

Sie können ein Modell für den Alltag wählen und für einzelne Anfragen oder geplante Automatisierungen wechseln. Ein Admin legt das Modell des Arbeitsbereichs und die Modelle für `!fast` und `!deep` fest.

## Verfügbarkeit und Voraussetzungen

Bei aktiver Abrechnung nutzen kostenlose Teams Claude Sonnet 5.6, bis ein Admin unter **Abrechnung** auf Team upgradet. Bis dahin bleiben gespeicherte Einstellungen sowie `!fast` und `!deep` auch bei geplanten Aufgaben wirkungslos. Nach dem Upgrade auf Team gelten die Einstellungen wieder und alle Modelle bleiben auch bei aufgebrauchtem Guthaben wählbar.

Die Befehle funktionieren im Webchat, in WhatsApp, Telegram, iMessage, Slack und Microsoft Teams. Bei nur einem Modell ist der Bereich Modell schreibgeschützt. Die Befehle ändern dann nichts.

## Verwendung

- Öffnen Sie **Einstellungen → Team → Modell**. Wählen Sie **Ihr persönlicher Standard** oder übernehmen Sie mit **Arbeitsbereichsstandard** die Einstellung des Teams. Ihre Wahl gilt nur für Sie in diesem Team. Sie können Setall auch [im Chat](change-settings-in-chat.md) um die Änderung bitten.
- Probieren Sie „!fast Fasse diese E-Mail zusammen“ oder „!deep Vergleiche beide Angebote“. Der Befehl kann überall als einzelnes Wort stehen. Im Webchat zeigt `!` die Modelle an.
- Im Webchat klicken Sie im Nachrichtenfeld auf **Ausgewogen** oder **Smart**, um das Modell für Ihre nächste Nachricht zu wählen. **Ausgewogen** ist Ihr übliches Modell, **Smart** das Modell hinter `!deep`. Zeigen Sie mit der Maus darauf, um das Modell zu sehen. Nach dem Senden gilt wieder **Ausgewogen**. Ein Befehl in der Nachricht hat Vorrang.
- Soll eine [geplante Automatisierung](scheduled-tasks.md) eines dieser Modelle verwenden, nehmen Sie `!fast` oder `!deep` in ihre Anweisung auf. Jeder Lauf nutzt das Modell, das dann für den Befehl festgelegt ist.
- Admins können für jeden Befehl **Standardmodell verwenden** wählen, um das übliche Modell beizubehalten. Unter **Chat-Apps → Slack → Verwalten** können sie für jeden Kanal, dem Setall beigetreten ist, ein Modell festlegen, auch in Slack Connect. Das geht auch auf Zuruf in jedem verifizierten internen Chat. Geben Sie außerhalb des Kanals seinen Namen an.
- Für Kanäle in Microsoft Teams wählen Admins das Modell unter **Chat-Apps → Microsoft Teams → Verwalten**. Alternativ bitten sie Setall [im Chat](change-settings-in-chat.md) darum. Private Kanäle haben kein eigenes Modell.

In einem geprüften internen Slack-Chat zeigt eine vorübergehende Reaktion 👀 auf Ihrer DM oder @Erwähnung, dass Setall daran arbeitet. Bei einem aktiven Befehl erscheint stattdessen ⚡ oder 🧠. Die fertige Antwort nennt das Modell. In externen oder ungeprüften Chats bleiben diese Hinweise verborgen.

## Grenzen

Ein aktiver Befehl hat Vorrang. Dann folgen das Modell des Slack- oder Teams-Kanals, Ihr persönlicher Standard und der Arbeitsbereichsstandard. Automatisierungen verwenden das Modell des Kanals oder des Arbeitsbereichs, sofern bei geplanten kein Befehl in der Anweisung steht. Automatisierungen mit einem [Skript](event-triggers.md) verwenden keines. In Slack Connect und in Chats mit Gästen oder ungeprüften Personen gelten für Nachrichten weder Ihr persönlicher Standard noch `!deep`. Sie können weiterhin `!fast` verwenden. Die geplante Automatisierung eines Mitglieds kann `!deep` auch dort verwenden, wo niemand den Befehl eingeben kann, etwa in einem Slack-Connect-Kanal. [Ziele](slack-goals.md), durch Ereignisse gestartete Automatisierungen und die externer Teilnehmer behalten das übliche Modell. In Teams verwenden Entwürfe für externe Chats das Modell des Kanals oder des Arbeitsbereichs, sofern Sie nicht `!fast` anfordern. Für Teams-Gruppenchats lässt sich kein eigenes Modell festlegen.

**Ausgewogen** und **Smart** fehlen im Webchat in kostenlosen Teams, bei nur einem Modell, wenn für `!deep` **Standardmodell verwenden** gewählt ist und wenn Ihr übliches Modell schon das hinter `!deep` ist. Eine Nachricht, die zur laufenden Antwort gehört, behält deren Modell. Mit **Nach dieser Antwort senden** neben Senden bekommt sie ihr eigenes.

Setall ignoriert Befehle in Code und zitierten Zeilen. Bei beiden Befehlen in einer Nachricht bleibt das übliche Modell aktiv.

## Häufige Irrtümer

Die nächste Anfrage verwendet wieder das übliche Modell. Die Befehle und **Smart** ändern keine gespeicherten Einstellungen.
