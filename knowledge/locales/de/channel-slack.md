---
id: channel-slack
title: Waka in Slack
summary: Waka zu Slack hinzufügen, Antworten ohne @Erwähnung aktivieren, Kanäle finden, Nachrichten und Dateien lesen, Beiträge posten und DMs an Kollegen senden.
---

## Überblick

Per DM, @Waka oder im verfolgten Thread fragen. Threads sind gemeinsam. Siehe [Formulare](slack-forms.md), [Canvas](slack-canvas.md), [Listen](slack-lists.md) und [Suche](slack-search.md).

Bei neuer @Erwähnung bis zu 20 Beiträge aus 24 Stunden (teils 15/Minute). Fragen Sie nach früheren Beiträgen, Bildern oder Dateien bis 100 MB.

Grüße zeigen intern ggf. Teamtools. Installer und Vollmitglieder erhalten sie in leeren DMs. Sprache: Einladung/Mitglied, Admin, Englisch. Grüße, Winken, DM-`help`, `!stop`, `!mute` gratis; Kanal-`help` kostet.

## Verfügbarkeit und Voraussetzungen

Admineinladungen sind feste DMs für Vollmitglieder, nie Gäste, Bots oder Entfernte. Erinnerung nach einem Tag, neues Limit nach sieben Tagen. Unklare Sendungen werden nicht wiederholt. Noch keine Konsolenfunktion.

Status unter Chat-Apps. Ein Team pro Workspace und umgekehrt. Admins brauchen Slack-Installationsrecht; neue Funktionen ggf. neu verbinden.

Bestätigte E-Mails ordnen Konten zu. Sonstige Vollmitglieder treten per DM, Formularantwort, Erwähnung oder geeignetem Post bei. Fehlende Rechte unter **Verwalten** neu verbinden.

## Verwendung

Neue Posts brauchen @Waka. Admins erlauben intern Antworten ohne Erwähnung im Chat oder unter **Chat-Apps → Slack → Verwalten → Zugriff**. Alle Kanäle brauchen eine Freigabe und schließen künftige ein; **Bearbeiten** speichert bleibende Ausnahmen sofort. Gäste/Externe brauchen immer @Waka. Jeder Post kostet Guthaben, Smalltalk nur eine kurze Prüfung. Fragen, Fehler und Feedback beantwortet Waka im Thread, Nachrichten an andere nicht. Längere Arbeit beginnt mit einer kurzen Ankündigung.

Admins wählen das [Kanalmodell](model-selection.md) (falls freigeschaltet). Einmalig gehen `!fast` und `!deep`.

1. **Zu Slack hinzufügen** ohne Konto, ggf. mit [Early Access](early-access.md). Admins nutzen auch Chat-Apps. Im selben Browser binnen 30 Minuten bestätigen.
2. Unter Slack → Verwalten → Zu Channels hinzufügen öffentliche Kanäle wählen, geteilte einzeln. Oder [Waka fragen](slack-channel-management.md); privat `/invite @Waka`. DMs ohne Einladung.
3. Vollmitglieder stoppen die letzte Antwort mit **Stopp**/`!stop`, in DMs nur eigene. Waka nennt sie. Auch [wartende Anfragen](top-ups.md) enden, Automatisierungen nicht.
4. Nach Beitrag, Datei oder Gruß folgt Waka dem Thread 7 Tage ohne neue Erwähnung. Im Kanal pausiert `!mute` Antworten für 7 Tage, behält den Kontext. @Waka setzt fort.
5. Anmeldekarten (öffnen nur für Sie), Antworten und [Ergebnisse](scheduled-tasks.md) meist im Thread.
6. Post anfordern oder Thread-Link für Antworten senden. Andere Ziele nennen Sie ggf. Intern dort freigeben, sonst per DM. Waka muss Mitglied sein, privat/geteilt auch Sie. Externe posten nur hier bei Automatik.
7. Private/geteilte Kanäle nur dort oder in Ihrer DM lesen/listen; Kanal nennen. Automatisierungen brauchen für andere Kanäle einen bestätigten Ersteller, lesen nie DMs. DM-Verlauf bleibt dort. Reaktionen intern erfragen: bis 20 Personen je Emoji, eventuell unvollständig.
8. „Frag Anna per DM, ob Freitag passt“ sendet oder zeigt bei Unklarheit eine Karte. „Erst freigeben“ verlangt Prüfung; bei Namensgleichheit Handles nutzen. Die DM nennt Sie und verlinkt den Thread nur für Berechtigte. Empfänger wählen Antwort im Thread oder privat per Bitte/Karte. Selbst-DMs gehen; Gruppen haben 2–7 Vollmitglieder einschließlich Ihnen. Slack Connect, Gäste und ungeprüfte Räume haben keine Suche/Kollegen-DMs, lokalen Verlauf nur interaktiv.

Admins trennen unter **Chat-Apps → Slack → Verwalten → Verbindung**, nicht im Chat. Trennung/Deinstallation stoppt Antworten und leert Cache. Ohne Neuverbindung entfallen Chats, Auslöser, Kanalgedächtnis und Nur-Slack-Mitglieder in 14 Werktagen; bei Workspace-Wechsel bleiben Konsolen-Chats.

## Grenzen

- Eindeutige @Namen benachrichtigen ggf. intern. In DMs, Vorschauen und Slack Connect nur Text.
- DMs nutzen persönliche/Teamressourcen; interne Räume Teamdateien, Automatisierungen, Docs, MCP und Skills, bevorzugt Teamkonten. [Persönliche/geteilte Konten](connected-accounts.md) brauchen je Thread erste Zustimmung, auch zum Lesen, außer dort verbunden. Alle sehen Ergebnisse. Ohne **Teamkonten in Slack-Kanälen** nur eigene ungeteilte Konten.
- Externe/Gasträume nutzen temporäre Dateien. Entwürfe, Dateien und Docs binnen 24 Stunden per DM prüfen, auch Änderungen. Posts öffnen neue Docs öffentlich; Ablehnen verwirft unveränderte Entwürfe.
- Nur Vollmitglieder im Team können in verfolgten Threads ohne Erwähnung antworten. Waka ignoriert Bots. [Vertretung](proactive-updates.md) hat Vorrang.
- Offene Karten ohne Erwähnung ändern lassen. Freigaben brauchen Klick oder ausschließlich @Waka.
- Nur-Slack: Team-/Kanalgedächtnis, keine Konsole/Adminrolle/Privaterinnerung. Slack-Anmeldung gibt regulären Zugang. Gäste brauchen Einladung und passende bestätigte E-Mail.
- Admins pausieren Slack Connect oder erlauben als **Extern** markierte Teamkonten, [APIs](custom-integrations.md) und [MCP](custom-mcp-servers.md), anfangs aus. Keine Privatkonten oder Verbindungsänderungen im Chat. Interne Postanfragen werden dort freigegeben, sonst per DM.
- Admins verwalten Zugriff/Posten intern. **Posten und hier nicht mehr fragen** beendet lokale Prüfungen auch nach Umbenennung; andere Freigaben bleiben.
- **+ Extern** aktiviert automatische Antworten. Externe nutzen erlaubte Teamtools und Guthaben, bestätigen, veröffentlichen Docs, pflegen Team- und Kanalgedächtnis und verwalten geplante Team-Automatisierungen ohne Platz, Konsole oder Privatkonten.
- [Zugriffshinweise](slack-notices.md) meist privat. Bei öffentlicher Anzeige erste Ablehnung pro Thread öffentlich, dann 10 Minuten privat.
- Gesperrte externe Anfragen erwähnen bis zu drei Kanaladmins oder senden Admin-DMs: **Aktivieren** beantwortet die Frage, **Jetzt nicht** lehnt ab. Einmal pro Kanal/24 Stunden.

## Häufige Irrtümer

DMs, Externe und Privatkontoräume trennen Sitzungen. Anfragende entscheiden. Grüße brauchen Slacks Hinweis.
