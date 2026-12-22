---
id: console-overview
title: Die Waka-Konsole
summary: Ein Rundgang durch die Waka-Web-Konsole: jede Seite der Seitenleiste und der Einstellungen, in welcher Sprache Waka antwortet und welche Einstellungen nur Team-Admins ändern können.
source: cd1b0686662d
---

## Überblick

In der Web-Konsole chatten Sie im Browser mit Waka und richten alles drumherum ein. Die Seitenleiste enthält die Seiten für die tägliche Arbeit. Das Zahnrad neben Ihrem Namen unten öffnet die Einstellungen mit den Seiten für das Team, seine Mitglieder, die Abrechnung und Ihr Profil. Zurück zu Waka führt zu den Hauptseiten zurück.

Hauptseiten:

- Chat: Ihre private Web-Unterhaltung mit Waka für das aktuelle Team.
- Chat-Apps: Verknüpfen Sie Ihr eigenes WhatsApp-, Telegram- oder iMessage-Konto und sehen Sie die Slack-Verbindung des Teams.
- Geplante Aufgaben: Ihre Aufgaben und die Aufgaben des Teams, als Liste oder Kalender. Unter Neue Aufgabe wählen Sie eine [Automatisierungsvorlage](automation-templates.md) oder eine eigene Aufgabe. Sie können Aufgaben bearbeiten, duplizieren, pausieren, fortsetzen oder abbrechen.
- Integrationen: Verbinden Sie externe Dienste, legen Sie fest, wer jedes Konto nutzen kann, und sehen Sie die eigenen MCP-Server des Teams.
- Docs: die Online-Docs, die Ihr Team mit Waka veröffentlicht hat. Suchen, filtern, öffnen, herunterladen oder teilen Sie sie.
- Skills: Durchsuchen Sie die integrierten Skills und die Team-Skills und laden Sie sie herunter.

Einstellungsseiten:

- Team: der Name und das Avatar-Bild des Teams, der Name, den Waka in Chats verwendet, seine Antwortsprache und die Zeitzone des Teams. Hier können Sie [Kommunikationsstil und Anweisungen festlegen oder ein Markenkit einrichten](personalization-and-brand-kit.md).
- Mitglieder: alle im Team, mit ihrer Rolle, ihrem Beitrittsdatum und der Angabe, ob sie WhatsApp, Telegram oder iMessage verknüpft haben.
- Abrechnung: das Guthaben und der Tarif des Teams. Die Seite erscheint nur, wenn die Abrechnung für Ihre Installation aktiviert ist.
- Profil: Ihr Name, Ihre E-Mail-Adresse, Ihre Sprache (Englisch, vereinfachtes Chinesisch, brasilianisches Portugiesisch oder Deutsch) und Zeitzone, die Teams, denen Sie angehören, Team verlassen, Konto löschen und Abmelden.

Ein neues Team beginnt auf der Einrichtungsseite mit drei Schritten und dem, was jeder bringt: Waka zu Slack oder, im [Pilotprogramm](channel-teams.md), zu Microsoft Teams hinzufügen (ohne beide: eine Chat-App verknüpfen), ein Tool verbinden und Kolleginnen und Kollegen einladen. Manche Installationen verlangen die ersten beiden Schritte: Bis beide erledigt sind, sehen die Admins eines neuen Teams ein Schloss an Chat, Geplante Aufgaben, Docs und Skills, die zur Einrichtung zurückführen, und unter Chat-Apps keine persönlichen Apps. Solange ein Schritt offen ist, zeigt eine Karte „Waka einrichten“ unten in der Seitenleiste, wie viele Schritte erledigt sind und welche Credits noch freizuschalten sind, und öffnet die Einrichtung erneut; wo die Schritte nicht verlangt werden, blendet das × sie für dieses Team in Ihrem Browser aus. Siehe [Erste Schritte](getting-started.md).

Unter Geplante Aufgaben erstellen Sie [Ereignisaktionen](event-triggers.md) für Webhooks und verwalten sie zusammen mit denen für Ihre Slack-Kanäle in der Liste.

## Verfügbarkeit und Voraussetzungen

Alle Mitglieder mit Konsolenzugang können jede Seite öffnen. Was sie ändern können, hängt von ihrer Rolle ab. Reine Teams-Mitglieder haben keinen Konsolenzugang. Mitglieder, die nur über Slack dabei sind, haben keinen Konsolenzugang, bis sie auf der Anmeldeseite „Mit Slack fortfahren“ wählen oder dem Team per Einladung oder Einladungslink beitreten. Einige Seiten hängen davon ab, was Ihre Installation eingerichtet hat: Chat-Apps zeigt WhatsApp, Telegram, iMessage oder Slack als nicht eingerichtet an, bis die Installation sie konfiguriert. Integrationen braucht den Verbindungskatalog für externe Dienste, und Abrechnung gibt es nur, wenn die Abrechnung aktiv ist.

Das Team-Menü oben in der Seitenleiste zeigt das aktuelle Team. Damit wechseln Sie das Team, erstellen ein neues Team, wo Ihre Installation mehrere Teams erlaubt, oder verwalten Ihr Konto und Ihre Teams. Ihr Konto-Menü unten zeigt das Guthaben Ihres Teams (wenn die Abrechnung aktiv ist), Profil, die Konsolensprache und Abmelden.

## Verwendung

Was Mitglieder tun können und was Admins vorbehalten ist:

- Chat-Apps: Alle verknüpfen und trennen nur ihre eigenen Konten. Nur Admins verbinden oder trennen den Slack-Workspace des Teams.
- Wenn **Microsoft Teams verbinden** unter Chat-Apps verfügbar ist, melden Sie sich als Waka-Admin mit einem globalen Microsoft-Administratorkonto an. Jede Microsoft-Organisation kann nur mit einem Waka-Team verknüpft werden und umgekehrt. Laden Sie das App-Paket für Ihren Teams-Admin herunter. Zum Chatten benötigt Ihr Team außerdem [Zugang zum Teams-Pilotprojekt](channel-teams.md), die installierte App und einen konfigurierten Bot. Bei der Installation oder Aktualisierung erlaubt der Besitzer des Teams oder Gruppenchats den Zugriff auf neue Nachrichten in diesem Bereich. Für Dateien muss die App auch im privaten Chat installiert oder aktualisiert werden. Hier verwalten Team-Admins den Zugriff auf geteilte Dateien und den automatischen Beitritt. Der Beitritt ist je Installation standardmäßig aktiv. Beim Abschalten bleiben alle bisherigen Mitglieder erhalten, auch reine Teams-Mitglieder.
- Geplante Aufgaben: Alle verwalten ihre eigenen persönlichen Aufgaben und können eine Team-Aufgabe pausieren. Andere Änderungen an einer Team-Aufgabe brauchen die Person, die sie erstellt hat, oder einen Admin.
- Integrationen: Alle können Konten hinzufügen, sie mit ausgewählten Personen oder dem ganzen Team teilen und ihre eigenen Konten verwalten. Nur Admins verwalten eigene MCP-Server und alle Teamkonten.
- Docs: Die Person, die ein Doc erstellt hat, oder ein Admin kann es umbenennen, löschen oder ändern, wer es sehen kann.
- Skills: Nur Admins können Team-Skills hinzufügen, importieren, bearbeiten, ein- oder ausschalten oder löschen sowie integrierte Skills ein- oder ausschalten.
- Unter Team kann jedes Mitglied sein [persönliches Modell](model-selection.md) wählen. Nur Admins ändern gemeinsame Einstellungen, übertragen die Admin-Rolle oder löschen das Team.
- Mitglieder: Alle sehen die Liste. Nur Admins laden Personen ein, verwalten Einladungen und den Einladungslink, ändern Rollen und entfernen Personen.
- Abrechnung: Alle sehen das Guthaben und den aktuellen Tarif, und Mitglieder können einen Admin um mehr Guthaben bitten. Nur Admins ändern den Tarif, laden Guthaben auf, richten automatisches Aufladen ein und sehen Rechnungen. Unter Nutzung sehen Sie Ihren Verbrauch, Admins den des ganzen Teams.
- Profil: immer Ihr eigenes. Jede Person bearbeitet nur ihr eigenes Profil. Ist die Abrechnung aktiviert, zeigt der Reiter Nutzung Ihre eigene Nutzung. Viele Einstellungen lassen sich auch [im Chat ändern](change-settings-in-chat.md).

## Grenzen

- Öffnen Sie das Creator-Programm über die Fußzeile der Website. Wählen Sie Ihre Plattform und prüfen Sie, welches Konto Sie markieren sollen. Fügen Sie #openwaka hinzu und weisen Sie gleich zu Beginn auf die möglichen Credits hin. Das Lark-Formular erfasst die E-Mail-Adresse Ihres Waka-Kontos und die Angaben zu Ihrem Beitrag. Machen Sie private Inhalte in Screenshots oder Aufnahmen unkenntlich.
- Der Web-Chat nimmt Text und angehängte Dateien mit jeweils bis zu 25 MB an. Sprachaufnahmen werden nur in WhatsApp transkribiert.
- Alles, was Sie sehen, gilt für das aktuelle Team.
- Die Konsole kann WhatsApp, Telegram, iMessage oder die Slack-App nicht selbst einrichten. Das erledigt, wer Ihre Installation betreibt. Ist eine App nicht eingerichtet, sehen Mitglieder „Noch nicht verfügbar. Fragen Sie Ihren Admin“.
- Das Löschen eines Teams auf der Seite Team oder das Löschen Ihres Kontos unter Profil erfolgt sofort und endgültig und verlangt eine zweite Verifizierung. Verifizierungsmethoden, Regeln für alleinige Admins und Sperren durch die Abrechnung finden Sie unter [Daten und Datenschutz](data-and-privacy.md).

## Häufige Irrtümer

- „Admins sehen eine andere Konsole.“ Admins sehen dieselben Seiten, mit zusätzlichen Bedienelementen wie Personen einladen, Team-Einstellungen und Tarifänderungen.
- „Die Seite Docs enthält alle meine Dateien.“ Sie listet veröffentlichte Docs auf. Dateien, die Waka für Sie oder das Team aufbewahrt, erreichen Sie über Waka im Chat.
- „Wenn ich die Sprache der Konsole ändere, ändern sich die Antworten von Waka.“ Das ändert die Sprache der Konsole. Im Chat antwortet Waka in der Sprache Ihrer letzten Nachricht. Die Antwortsprache des Teams (oder Ihre eigene Spracheinstellung, falls das Team keine hat) gilt für Ergebnisse geplanter Aufgaben, die festen Slack-Nachrichten von Waka und Nachrichten ohne erkennbare Sprache, etwa nur ein Link, eine Datei oder ein Emoji.
