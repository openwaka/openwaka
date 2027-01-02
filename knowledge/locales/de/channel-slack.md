---
id: channel-slack
title: Setall in Slack
summary: Setall zu Slack hinzufügen, Antworten ohne @Erwähnung verwalten, Kanäle finden, Nachrichten und Dateien lesen, Beiträge posten und DMs an Kollegen senden.
---

## Überblick

Schreiben Sie eine DM, erwähnen Sie @Setall oder antworten Sie im verfolgten Thread. Kanal- und Gruppen-Threads sind standardmäßig gemeinsam. Sammeln Sie Antworten mit [Formularen](slack-forms.md). Bearbeiten Sie Texte gemeinsam in einem [Slack-Canvas](slack-canvas.md) und verfolgen Sie Aufgaben mit [Slack-Listen](slack-lists.md). [Öffentliche Kanäle durchsuchen](slack-search.md).

Bei einer @Erwähnung in einem neuen Beitrag kann Setall bis zu 20 frühere Beiträge sehen (teils 15 pro Minute). In bestätigten internen Kanälen dürfen diese auch mehrere Tage zurückliegen, sonst höchstens 24 Stunden. Fragen Sie nach früheren Beiträgen, Bildern oder Dateien bis 100 MB. Mehr zu [gespeicherten Kanalnachrichten](data-and-privacy.md). In verifizierten internen Chats können Sie über Links neben den Kernaussagen einer Kanalzusammenfassung den ursprünglichen Beitrag oder die jeweilige Antwort öffnen.

Setall begrüßt neue Kanäle, bei verifizierten internen Kanälen auch mit Toolliste. Wer installiert oder als Vollmitglied eine leere DM öffnet oder schreibt, erhält einmal eine DM. Automatische Sprache nach Einladung oder Mitglied, dann Admin, dann Englisch. Grüße, Winken, DM-`help`, `!stop` und `!mute` sind gratis. Kanal-`help` zählt als Anfrage.

In verifizierten internen Chats reagiert Setall sofort mit 👀 auf DMs und @Erwähnungen. Bei Beiträgen und Antworten ohne @Erwähnung erscheint 👀 erst, wenn Setall etwa eine Suche startet. Eine einleitende Nachricht entfällt dann. In allen Fällen erscheint die Fortschrittskarte im Thread der ursprünglichen Nachricht, sobald Setall die Aktion beginnt oder fortsetzt. Schon bei der Suche nach Aktionen kann die Karte eine App aus dem Katalog nennen, etwa „Nutzt Notion…“. Während Setall auf Ihre Bestätigung wartet, verschwindet die Karte. Wenn die Arbeit endet, entfernt Setall die Karte und die Reaktion, auch wenn es keine Antwort gibt.

## Verfügbarkeit und Voraussetzungen

Eine vom Admin angeforderte Einladung kommt als feste DM mit dessen Namen. Sie gilt nur für Slack-Vollmitglieder, nicht für Gäste, Bots oder aus dem Team entfernte Personen. Nach einem Tag ist eine Erinnerung möglich; sieben Tage nach dem letzten Sendeversuch beginnt die Frist neu. Unbestätigte Sendungen werden nicht automatisch wiederholt. Die Konsole bietet diese Einladung noch nicht an.

Verfügbarkeit unter Chat-Apps, auch auf setall.com. Ein Setall-Team pro Slack-Workspace und umgekehrt. Nur Admins verbinden (Slack-Installationsrecht nötig) oder trennen. Mitglieder sehen den Status. Für neue Funktionen ggf. neu verbinden.

Verifizierte Slack-E-Mails ordnen Teamkonten zu. Vollmitglieder ohne Treffer erhalten bei der ersten DM, Formularantwort, Erwähnung oder einem passenden Beitrag in einem dafür aktivierten Kanal reinen Slack-Zugang. Fehlt eine Berechtigung, verbindet ein Admin Slack unter **Verwalten** erneut.

## Verwendung

Senden Sie eine [Sprachnachricht](files-and-code.md) per DM oder erwähnen Sie dabei @Setall in einem bestätigten internen Kanal.

Verifizierte interne Kanäle antworten standardmäßig ohne @Erwähnung (auch Kanäle, denen Setall später beitritt). Um in einem Kanal eine @Erwähnung zu verlangen, können Admins das im Chat anfordern oder unter **Chat-Apps → Slack → Verwalten → Bearbeiten** ausschalten (wird sofort gespeichert). Erwähnen Sie Setall in Kanälen mit Gästen oder Externen beim Start eines Threads. Jeder neue Beitrag kostet Credits, auch ohne Antwort. Eindeutiger Smalltalk und Ankündigungen kosten nur eine kurze Prüfung. Bei Fragen, Bitten, Fehlermeldungen und Feedback hilft Setall im Thread. Bei Nachrichten an andere bleibt Setall still. In DMs oder bei einer @Erwähnung kann Setall vorab sagen, was geprüft wird.

Admins wählen das [Kanalmodell](model-selection.md) (falls freigeschaltet). Einmalig gehen `!fast` und `!deep`.

1. **Zu Slack hinzufügen** meldet Sie [ohne Konto](who-can-use-waka.md) an und verbindet das Team. Admins können Webchat oder Chat-Apps nutzen. Binnen 30 Minuten im selben Browser bestätigen. Verlangt die Installation [Early Access](early-access.md), brauchen Sie für ein neues Team vorher eine Zusage.
2. Nach Einrichtung oder unter **Chat-Apps → Slack → Verwalten → Zu Channels hinzufügen** öffentliche Kanäle wählen (geteilte einzeln), [Setall bitten](slack-channel-management.md) oder privat per `/invite @Setall` einladen. DMs ohne Einladung.
3. Vollmitglieder stoppen die letzte Thread-Antwort mit **Stopp** oder `!stop`, in DMs nur die eigene. Setall nennt die Person. `!stop` beendet auch Ihre Anfrage, die [auf Guthaben wartet](top-ups.md). Automatisierungen gehen weiter.
4. Nach einem Beitrag, einer Datei oder einer Begrüßung von Setall können Vollmitglieder 7 Tage lang ohne Erwähnung nachfragen. Im Kanal pausiert `!mute` Antworten für 7 Tage, behält den Kontext. @Setall setzt fort.
5. Nur Sie können Ihre Anmeldekarte öffnen. Antworten und [Ergebnisse](scheduled-tasks.md) bleiben meist im Thread. In verifizierten internen Kanälen können alle Mitglieder [Rückfragen stellen](slack-notices.md). Nur die ursprünglich fragende Person kann einen Zeitplan festlegen.
6. Per DM oder Kanal um Posts bitten oder Thread-Link für Antworten senden. Andere Ziele zeigen Ihren Namen, falls bekannt. Vorschau prüfen, bei Anfragen in internen Unterhaltungen im selben Thread, sonst per DM. Setall muss Mitglied sein, in privaten oder geteilten Kanälen auch Sie. Externe posten nur hier bei Automatik. Wenn Außenstehende mitlesen können, lehnt Setall Beiträge mit Nachrichtenlinks zu anderen Slack-Kanälen vollständig ab.
7. In Slack private und geteilte Kanäle nur als Mitglied dort oder per DM auflisten und lesen. Kanal nennen. DM-Verlauf nur in Ihrer DM. Geplante Automatisierungen brauchen für andere Kanäle einen verifizierten Ersteller und lesen keine DMs. Fragen Sie im internen Chat „Wer hat mit ✅ reagiert?“ Slack nennt teils nur einige Personen. Setall zeigt bis zu 20 pro Emoji.
8. „Frag Anna per DM, ob Freitag passt“ eingeben. Setall sendet die DM direkt oder zeigt im Zweifel eine Karte. Mit „Ich möchte das erst freigeben“ prüfen Sie sie vorher. Bei Namensgleichheit Handles nutzen. Andere sehen Ihren Namen und den Link zum Thread nur, wenn sie den Kanal öffnen können. Fragen Sie aus einem Kanal-Thread, sagt die Person Setall, ob die Antwort in diesen Thread oder nur an Sie geht, oder wählt das auf einer Karte mit dem genauen Text. Sonst kann sie Setall bitten, Ihnen zu antworten. Eigene DMs möglich. Bei Slack Connect, Gästen oder unklarer Teilnahme keine Kanalsuche oder Kollegen-DMs, lokaler Verlauf nur interaktiv. Für eine Gruppen-DM nennen Sie die Kollegen. Setall fügt Sie automatisch hinzu. Insgesamt sind es 2–7 Vollmitglieder.

Admins trennen die Verbindung unter **Chat-Apps → Slack → Verwalten → Verbindung**, nicht im Chat. Das stoppt wie eine Deinstallation in Slack die Antworten und leert den Cache (max. 30 Tage). Ohne Neuverbindung löscht Setall Chats, Auslöser, Kanalgedächtnis und reine Slack-Mitglieder binnen 14 Werktagen. Workspace-Wechsel ebenso, außer Chats mit Konsolenzugang.

Im [Webchat](web-chat.md) und in Webzielen können Vollmitglieder öffentliche Kanäle, in denen Setall ist, ohne eigenen Beitritt lesen. Zum Posten müssen beide Mitglied sein. Für private und geteilte Kanäle müssen zudem Gespräch und Ergebnisse privat bleiben.

## Grenzen

- Eindeutige @Namen benachrichtigen ggf. intern; in freigegebenen Slack-Connect-Kanälen nur für interne Teammitglieder, die selbst in diesem Kanal sind (erst beim Veröffentlichen, nie in der Vorschau). In DMs, Vorschauen, Gast- und ungeprüften Räumen bleibt es Text.
- DMs nutzen persönliche und Teamressourcen. Geprüfte interne Räume nutzen Teamdateien, Automatisierungen, Docs, MCP, Skills und bevorzugt Teamkonten. [Eigene oder geteilte Konten](connected-accounts.md) bestätigen Sie im Thread beim ersten Zugriff, auch zum Lesen. Dort verbundene dürfen gleich gelesen werden. Alle sehen Ergebnisse.
- Slack Connect, Gast- und ungeprüfte Räume standardmäßig mit temporären Dateien. Entwürfe, Dateien und neue Docs binnen 24 Stunden per DM prüfen. Posts machen neue Docs per Link öffentlich. Änderungen erneut prüfen. Ablehnen verwirft Entwurf und unveränderte neue Docs.
- Erst altes Team trennen, erneut versuchen oder Webchat nutzen.
- Vollmitglieder im Team können in verfolgten Threads ohne Erwähnung antworten. Setall ignoriert Bots. [Vertretung](proactive-updates.md) hat Vorrang.
- Bei offener Freigabe, Antwort oder Anmeldung Änderungen ohne @Setall anfordern. Zur Freigabe klicken Sie oder erwähnen nur @Setall. Ohne Erwähnung gibt Ihre Antwort nichts frei.
- Reiner Slack-Zugang bietet Team- und Kanalgedächtnis, keine Konsole, Adminrolle oder persönliche Erinnerung. Slack-Anmeldung bei Setall gibt regulären Zugang. Gäste brauchen Admineinladung und passende verifizierte E-Mail.
- Admins pausieren Slack Connect, aktivieren **Externen standardmäßig erlauben zu fragen** (Konsole **Zugriff** oder Chat, für bestehende und künftige externe Kanäle ohne eigene Regel) oder erlauben Teamressourcen. Antworten standardmäßig per DM prüfen. Posts, um die Sie in einer internen Unterhaltung bitten, geben Sie im selben Thread frei, andere per DM. Nur als **Extern** markierte Teamkonten, [APIs](custom-integrations.md) und [MCP-Server](custom-mcp-servers.md) (Standard aus). Keine Privatkonten oder Verbindung und Trennung im Chat.
- In jedem verifizierten internen Chat können Admins prüfen und ändern, wer fragen darf und wie Setall postet: Ohne externe Fragen teilen Antworten und neue Beiträge einen Modus; mit **+ Extern** gehen Antworten direkt raus und der Schalter gilt nur für neue Beiträge (Standard: Erst Vorschau). **Posten und hier nicht mehr fragen** beendet Prüfungen auch nach Umbenennung. Tool-Freigaben von Teammitgliedern in externen Kanälen gehen immer per DM an sie, auch bei automatischem Senden (ohne Rückfall in den externen Kanal).
- **+ Extern** aktiviert automatische Antworten; in Threads, in denen Setall schon geantwortet hat, können Externe 7 Tage nach der letzten `@Setall`-Erwähnung eines internen Vollmitglieds (solange nicht mit `!mute` pausiert und keine Freigabe oder Rückfrage offen ist) auch ohne `@Setall` nachfragen (Antwort direkt im Thread, auf Teamguthaben). Externe nutzen erlaubte Teamtools und Guthaben, bestätigen, nutzen nur das Kanalgedächtnis ohne Zugriff auf Teamdateien, Teamgedächtnis oder Team-Skills und verwalten geplante Team-Automatisierungen ohne Platz, Konsole oder Privatkonten. Externe verwalten nur eigene Docs aus diesem Kanal. Öffentliche Links erlauben nur das Lesen.
- [Zugriffshinweise](slack-notices.md) meist privat. Bei öffentlicher Anzeige erste Ablehnung pro Thread öffentlich, dann 10 Minuten privat.
- Fragt jemand von außen in einem dafür gesperrten Slack-Connect-Kanal, erwähnt Setall im Thread bis zu drei Admins des Kanals. Diese wählen **Aktivieren** oder **Jetzt nicht**. Nach dem Aktivieren beantwortet Setall die Frage. Ist kein Admin im Kanal, schreibt Setall den Admins per DM. Einmal pro Kanal in 24 Stunden.

## Häufige Irrtümer

Einzel-DMs und Externe trennen Sitzungen pro Person. Nur Anfragende entscheiden. Fehlt der Gruß, hat Slack Setall eventuell nicht benachrichtigt.
