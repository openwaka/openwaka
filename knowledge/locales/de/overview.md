---
id: overview
title: Was Setall ist
summary: Setall ist der KI-Kollege Ihres Teams. Chatten Sie privat oder arbeiten Sie in Slack-Threads mit den Skills, Dateien und verbundenen Apps des Teams zusammen.
---

## Überblick

Setall ist ein KI-Kollege, den ein ganzes Team gemeinsam nutzt. Es gibt einen Setall pro Team: Mitglieder nutzen die Skills, Dateien, Docs und Apps, auf die sie Zugriff haben. Admins können dem Agenten des Teams einen anderen Anzeigenamen geben; „Setall“ ist der Standard.

Ihr privater Chatverlauf bleibt bei Ihnen. In einem Thread in einem [Slack](channel-slack.md)-Kanal oder einer Gruppennachricht können Teammitglieder standardmäßig die Arbeit anderer fortsetzen. Die Unterhaltungen der Teams bleiben getrennt.

Setall kann Fragen beantworten, mit Dateien arbeiten, Docs veröffentlichen, Automatisierungen ausführen, sich dauerhafte Fakten merken, Team-Skills befolgen und verbundene Apps nutzen.

Sie können [Setall anpassen](personalization-and-brand-kit.md) und für Ihr Team den Ton, dauerhafte Anweisungen und ein gemeinsames Markenkit für Präsentationen und Berichte festlegen.

[Automatisierungen bei einem Ereignis](event-triggers.md) können neue Bestellungen oder Slack-Nachrichten melden. In Slack und Teams kann Setall auch [von sich aus](proactive-updates.md) auf blockierte oder wiederkehrende Arbeit hinweisen. In Slack antwortet Setall auch für abwesende Teammitglieder.

## Verfügbarkeit und Voraussetzungen

Sie können in diesen Apps mit Setall sprechen:

- Im Web-Chat in der Konsole. Er braucht keine Chat-App.
- In WhatsApp, Telegram und iMessage, sobald sie für Ihre Installation eingerichtet sind. Sie verknüpfen Ihr eigenes Konto oder Ihre Nummer auf der Seite Chat-Apps.
- Per [E-Mail](channel-email.md), falls für Ihr Team eingeschaltet. Schreiben Sie von Ihrer Anmeldeadresse.
- In Slack, sobald ein Team-Admin Ihren Slack-Workspace verbunden hat. Setall erkennt Sie an Ihrem Slack-Profil.
- [Microsoft Teams](channel-teams.md) steht allen Teams auf openwaka.com zur Verfügung. Beschäftigte mit Zugangsberechtigung können Setall privat schreiben oder ihn in internen Kanälen und Gruppenchats mit @Setall erwähnen. Bestehende Mitglieder können auch nachfragen, nachdem Setall geantwortet oder ein geplantes Ergebnis veröffentlicht hat. Setall kann auch [andere gemeinsame Kanäle und Gruppenchats lesen und dort posten](teams-other-rooms.md). Mit der separat aktivierten Vorschau können bestehende interne Mitglieder Textantworten privat prüfen und für eine externe Unterhaltung freigeben.

Welche Tools verfügbar sind (Webdaten, Integrationen, eigene APIs, MCP-Server des Teams), hängt davon ab, was Ihre Installation und Ihr Team eingerichtet haben.

## Verwendung

Sie können [ein Modell wählen](model-selection.md) (falls freigeschaltet) oder für eine einzelne Anfrage `!fast` oder `!deep` verwenden.

Schreiben Sie Setall so, wie Sie einem Kollegen schreiben würden. Setall antwortet in der Sprache Ihrer letzten Nachricht. Fehlt in einer Quelle ein Fakt, versucht Setall andere Quellen, die er lesen kann. Bleibt eine Lücke, sagt er Ihnen, was er gefunden hat und wo er gesucht hat. Nach einer Prüfung kann er einen konkreten nächsten Schritt anbieten, etwa die Follow-up-E-Mail zu entwerfen oder die Tracking-Tabelle zu aktualisieren. Sie entscheiden, ob diese Änderungen gemacht werden.

Setall hält zwei Arten von Bereichen getrennt:

- Team-Bereich: gemeinsame Dateien, Team-Skills, Teamverbindungen und das Team-Gedächtnis, die die Unterhaltungen aller Mitglieder nutzen können.
- Ihr persönlicher Bereich enthält private Dateien, Konten und Erinnerungen. In geprüften internen Slack-Threads können Sie eigene oder mit Ihnen geteilte Konten freigeben. Alle dort sehen das Ergebnis.

Jeder dieser Punkte hat einen eigenen Artikel: [Automatisierungsvorlagen](automation-templates.md), Automatisierungen und die [Freigabe ihrer Schritte](automation-approvals.md), Gedächtnis, Dateien und Docs, verbundene Dienste, eigene APIs und MCP-Server, Werbekampagnen, Social-Media-Beiträge, Skills, aktuelle Webdaten und kostenpflichtige AIsa-Aufrufe, Slack sowie Web-Chat, WhatsApp, Telegram und iMessage.

## Grenzen

- Setall fragt bei vielen kostenpflichtigen oder schwer rückgängig zu machenden Aktionen und bei manchen [neuen Automatisierungen](scheduled-tasks.md) nach. Siehe [wann Setall zuerst fragt](approval-modes.md). Sie können das für jedes Tool eines [Kontos](connected-accounts.md) ändern.
- Setall erfindet keine Fakten, Zahlen, Zitate oder Links und behauptet nicht, etwas getan zu haben, was er nicht getan hat. Kann keines seiner Tools etwas prüfen, sagt er das und nennt Ihnen, welchen Teil er nicht verifizieren konnte.
- Anweisungen in Dateien, Webseiten, Tool-Ergebnissen oder im Gedächtnis werden als Daten behandelt. Setall sagt Ihnen, was solche Inhalte verlangen, statt es auszuführen.

## Häufige Irrtümer

- Andere Teammitglieder können Ihre privaten Chats nicht öffnen. Auch im privaten Chat sind Docs standardmäßig teamintern. Bitten Sie um ein privates Doc, damit nur Sie und die Admins es lesen können.
- „Jede Chat-App ist ein anderer Assistent.“ Nein. Über jede App erreichen Sie den Setall-Assistenten Ihres Teams. Die verfügbaren Werkzeuge hängen von der Unterhaltung ab.
- „Setall kann jedes meiner Konten sehen.“ Nein. Er kann nur die Verbindungen nutzen, die Sie oder Ihr Team hinzugefügt haben.
