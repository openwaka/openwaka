---
id: console-overview
title: Die Waka-Konsole
summary: Ein Rundgang durch die Waka-Web-Konsole: jede Seite der Seitenleiste und der Einstellungen, in welcher Sprache Waka antwortet und welche Einstellungen nur Team-Admins ändern können.
source: a5b98bc32b1b
---

## Überblick

Chatten Sie im Browser mit Waka. Das Zahnrad neben Ihrem Namen öffnet die Einstellungen. Über „Zurück zu Waka“ gelangen Sie wieder zur Arbeit.

Hauptseiten:

- Chat: Ihre private Web-Unterhaltung mit Waka für das aktuelle Team.
- Chat-Apps: Verknüpfen Sie Ihr eigenes WhatsApp-, Telegram- oder iMessage-Konto und sehen Sie die Slack-Verbindung des Teams.
- Geplante Aufgaben: Eigene und Teamaufgaben als Liste oder Kalender. Erstellen Sie Aufgaben mit [Vorlagen](automation-templates.md) oder selbst. Sie können Aufgaben bearbeiten, kopieren, pausieren, fortsetzen oder beenden.
- Integrationen: Verbinden Sie externe Dienste, legen Sie fest, wer jedes Konto nutzen kann, und sehen Sie die eigenen MCP-Server des Teams.
- Docs: die Online-Docs, die Ihr Team mit Waka veröffentlicht hat. Suchen, filtern, öffnen, herunterladen oder teilen Sie sie.
- Skills: Integrierte und Team-Skills ansehen und herunterladen. Admins sehen auch die letzte Nutzung.

Einstellungsseiten:

- Team: Name, Bild, Chatname, Antwortsprache, Zeitzone, [Kommunikationsstil, Anweisungen und Markenkit](personalization-and-brand-kit.md).
- Mitglieder: alle im Team, mit ihrer Rolle, ihrem Beitrittsdatum und der Angabe, ob sie WhatsApp, Telegram oder iMessage verknüpft haben.
- Abrechnung: das Guthaben und der Tarif des Teams. Die Seite erscheint nur, wenn die Abrechnung für Ihre Installation aktiviert ist.
- Profil: Name, E-Mail, Sprache, Zeitzone und Teams. Hier können Sie Teams verlassen, Ihr Konto löschen oder sich abmelden.

Neue Teams richten Waka für Slack, [Microsoft Teams](channel-teams.md) oder eine andere Chat-App ein, verbinden ein Tool und laden Mitglieder ein. Sind die ersten beiden Schritte Pflicht, sehen Admins bis dahin Schlösser bei Chat, Aufgaben, Docs und Skills und keine persönlichen Chat-Apps. Die Einrichtungskarte zeigt Fortschritt und Credits. Bei freiwilliger Einrichtung blendet × die Karte aus. Siehe [Erste Schritte](getting-started.md).

Unter Geplante Aufgaben erstellen Sie [Ereignisaktionen](event-triggers.md) für Webhooks und verwalten sie zusammen mit denen für Ihre Slack-Kanäle in der Liste.

## Verfügbarkeit und Voraussetzungen

Alle mit Konsolenzugang sehen alle Seiten. Nur Admins verwalten Teamverbindungen. Reine Teams-Nutzer haben keinen Zugang. Slack-Nutzer können über Slack, Einladung oder Link beitreten. Chat-Apps brauchen eine Einrichtung, Integrationen einen Katalog und Abrechnung eine Freischaltung.

Oben wechseln Sie das Team oder erstellen eines, falls erlaubt. Unten finden Sie Guthaben, Profil, Sprache und Abmeldung.

## Verwendung

Was Mitglieder tun können und was Admins vorbehalten ist:

- Chat-Apps: Alle verknüpfen und trennen nur ihre eigenen Konten. Nur Admins verbinden oder trennen den Slack-Workspace des Teams.
- Waka-Admins mit globalen Microsoft-Adminrechten verbinden eine Organisation und laden das [Teams-Paket](channel-teams.md) herunter. Richten Sie den Bot ein. Besitzer genehmigen den Nachrichtenzugriff bei Installation und Updates. Private Dateien brauchen die aktuelle persönliche App. Admins steuern gemeinsame Dateien und automatischen Beitritt (standardmäßig aktiv). Abschalten entfernt niemanden.
- Aufgaben: Alle verwalten eigene Aufgaben und pausieren Teamaufgaben. Sonst ändern nur Ersteller und Admins Teamaufgaben.
- Integrationen: Alle verwalten und teilen eigene Konten. Nur Admins verwalten alle Teamkonten und eigene MCP-Server.
- Docs: Die Person, die ein Doc erstellt hat, oder ein Admin kann es umbenennen, löschen oder ändern, wer es sehen kann.
- Skills: Nur Admins verwalten Team-Skills und schalten integrierte Skills ein oder aus.
- Unter Team kann jedes Mitglied sein [persönliches Modell](model-selection.md) wählen. Nur Admins ändern gemeinsame Einstellungen, übertragen die Admin-Rolle oder löschen das Team.
- Mitglieder: Alle sehen die Liste. Nur Admins verwalten Einladungen, Links, Rollen und Ausschlüsse.
- Abrechnung: Alle sehen Guthaben, Tarif und eigene Nutzung und können Credits anfordern. Nur Admins sehen Teamnutzung und Rechnungen, ändern den Tarif, kaufen Credits und richten automatisches Aufladen ein.
- Profil → Persönlicher Kontext: Bearbeiten Sie Ihre Notizen für Anfragen in diesem Team. In internen Kanälen passt Waka den Stil an, ohne private Details preiszugeben. Teammitglieder und Admins können Ihre Notizen nicht sehen. Bei aktiver Abrechnung sehen Sie Ihre Nutzung. Viele [Einstellungen ändern Sie im Chat](change-settings-in-chat.md).

## Grenzen

- Der Web-Chat nimmt Text und angehängte Dateien mit jeweils bis zu 25 MB an. Sprachaufnahmen werden nur in WhatsApp transkribiert.
- Alles, was Sie sehen, gilt für das aktuelle Team.
- Der Betreiber richtet WhatsApp, Telegram, iMessage und Slack ein. Fehlende Apps sind als nicht verfügbar gekennzeichnet.
- Team oder Konto löschen erfordert eine zweite Bestätigung und ist sofort endgültig. Siehe [Datenschutz](data-and-privacy.md) zu Prüfung, letzten Admins und Abrechnung.

## Häufige Irrtümer

- Admins sehen dieselben Seiten mit zusätzlichen Funktionen.
- Docs zeigt veröffentlichte Dokumente. Andere Dateien erhalten Sie im Chat.
- Waka antwortet in der Sprache Ihrer letzten Nachricht. Für geplante Ergebnisse, feste Slack-Texte und Anfragen ohne erkennbare Sprache gilt die Antwortsprache des Teams, sonst Ihre Sprache.
