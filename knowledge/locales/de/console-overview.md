---
id: console-overview
title: Die Setall-Konsole
summary: Ein Rundgang durch die Setall-Web-Konsole: jede Seite der Seitenleiste und der Einstellungen, in welcher Sprache Setall antwortet und welche Einstellungen nur Team-Admins ändern können.
---

## Überblick

Im Browser mit Setall chatten. Die Seitenleiste führt zur Arbeit, das Zahnrad ganz unten zu den Einstellungen. In der schmalen Seitenleiste heißen sie Optionen, Automatisierungen Abläufe und Integrationen Tools.

- [Chat](web-chat.md): Ihre privaten Chats mit Setall im aktuellen Team, aufgelistet unter „Zuletzt“ und „Archiviert“.
- [Aktivität](activity.md): was auf Sie wartet, etwa Freigaben und nicht abgeschlossene geplante Automatisierungen.
- [Ziele](slack-goals.md): Ergebnisse, an denen Setall über mehrere Tage arbeitet.
- Chat-Apps: WhatsApp, Telegram oder iMessage verbinden, [Setall per E-Mail schreiben](channel-email.md) und den Slack- oder Teams-Chat des Teams öffnen.
- [Automatisierungen](scheduled-tasks.md): eigene und die des Teams in einer Liste, geplante auch als Kalender. Nach Auslöser filtern. Unter Neue Automatisierung eine [Vorlage](automation-templates.md) oder einen eigenen Auftrag wählen. Geplante lassen sich bearbeiten, duplizieren, pausieren, fortsetzen oder abbrechen, durch Ereignisse gestartete pausieren, fortsetzen oder löschen. Mit **Webhook** startet eine Automatisierung bei einem [Webhook](event-triggers.md). Für Apps, Slack-Kanäle und [Webseiten](watch-pages.md) fragen Sie im Chat. Der Filter [Systemroutinen](proactive-updates.md) zeigt, was Setall von sich aus prüft.
- Integrationen: Dienste verbinden, Zugriff pro Konto wählen, eigene APIs und MCP-Server sehen. Admins verbinden Werbe- und Social-Media-Konten dort oder im Chat; siehe [Werbekampagnen](ad-campaigns.md) und [Social-Media-Beiträge](social-media.md).
- Docs: veröffentlichte Team-Docs, [Websites](sites.md) und [Websites mit Anmeldung](sites-with-sign-in.md) suchen, filtern, öffnen, herunterladen oder teilen.
- Skills: integrierte und Teamskills ansehen, herunterladen und benötigte Konten verbinden. Admins sehen auch die letzte Nutzung. Unter Meine Präferenzen sehen Sie Ihre persönlichen Erinnerungen und Profilnotizen.

Einstellungen:

- Team: Name, Bild, Zeitzone, Setalls Chatname und Antwortsprache, [Stil, Anweisungen und Markenkit](personalization-and-brand-kit.md).
- Mitglieder: Rollen, Beitrittsdatum und verknüpfte Chat-Apps.
- Abrechnung: falls aktiv, Guthaben, Tarif und [unterbrochene Anfragen](top-ups.md).
- Profil: Name, E-Mail, Sprache (Deutsch, Englisch, vereinfachtes Chinesisch, brasilianisches Portugiesisch), Zeitzone, Teams, Verbinden des in Teams genutzten Microsoft-Kontos (sofern verfügbar), Entfernen von [Websites](use-websites.md), auf denen Sie angemeldet bleiben, [angemeldete Geräte](signed-in-devices.md) ansehen und abmelden, Austritt, Kontolöschung und Abmeldung.

Die Einrichtung zeigt Schritte und Prämien. Slack oder [Teams](channel-teams.md) hinzufügen (sonst Chat-App), Tool verbinden und Kollegen einladen. Teils sind die ersten zwei Pflicht. Bis dahin führen Chat, Automatisierungen, Docs, Dateien und Skills neue Admins zur Einrichtung, persönliche Apps fehlen. Einrichten unten in der Seitenleiste zeigt den Fortschritt. Ein Klick zeigt mögliches Guthaben und führt zurück zur Einrichtung. Bei freiwilliger Einrichtung mit × im Browser ausblenden. Siehe [Einstieg](getting-started.md). Teams aus einer Early-Access-Zusage starten direkt im Chat.

## Verfügbarkeit und Voraussetzungen

Alle mit Konsolenzugang sehen alle Seiten. Bei reinem Teams-Zugang „Mit Microsoft Teams fortfahren“ wählen, sofern verfügbar. Bei reinem Slack-Zugang per Slack anmelden oder per Einladung oder Link beitreten. Chat-Apps und Abrechnung erfordern Einrichtung. Eigene APIs und MCP funktionieren ohne Katalog.

Oben in der Seitenleiste Team wechseln, ggf. erstellen oder verwalten. Ihr Bild unten öffnet das Kontomenü mit ggf. Guthaben, Profil, Sprache und Abmeldung. Verlangt die Installation [Early Access](early-access.md), können Sie ein neues Team erst nach der Zusage erstellen.

## Verwendung

- Profil → Abteilung: Wählen Sie Ihre Abteilung in diesem Team; die Auswahl wird sofort gespeichert. Nicht festgelegt leert das Feld. Nur Sie können es ändern, auch im Einzelchat mit Setall. Sobald ein Admin sie bestätigt, können Sie mit [Konten, die mit dieser Abteilung geteilt sind](department-accounts.md), Daten lesen.
- Profil → Avatar: eigenes Bild hochladen, ersetzen oder mit Entfernen zur Initiale zurückkehren. PNG, JPEG, WebP oder GIF bis 10 MB und 40 Millionen Pixel. Setall erstellt einen kleinen quadratischen Ausschnitt aus der Mitte; Animationen verwenden das erste Bild. Mitglieder aller Ihrer Teams sehen es in der angemeldeten Web-App. Siehe [Daten und Datenschutz](data-and-privacy.md).
- Profil → Darstellung: Wählen Sie ein helles oder dunkles Design oder das Ihres Geräts, Inter oder die Systemschrift, eine schmale, eine breite (mit Ihren Chats) oder eine Seitenleiste nur mit Symbolen und einen normalen oder breiten Chat. Auf dem Smartphone gibt es nur Design und Schriftart. Jede Auswahl gilt sofort und nur in diesem Browser. Veröffentlichte Docs behalten ihr eigenes Aussehen.
- Chat-Apps: Eigene Konten selbst verbinden oder trennen. Nur Admins verbinden das Slack des Teams. Einstellungen und Trennen stehen bei jeder App unter **Verwalten**.
- Setall-Admins, die bei Microsoft Teams- oder globale Administratoren sind, verbinden eine Organisation und laden das [Teams-Paket](channel-teams.md). Bei eigener Installation den Bot einrichten. Installation oder Update fragt nach der Zustimmung zum Nachrichtenzugriff. Persönliche App für private Dateien installieren oder aktualisieren. Admins steuern gemeinsame Dateien, automatischen Beitritt (anfangs an, Abschalten behält Mitglieder), Teams-Zugriff und Kanalmodelle.
- Eigene Automatisierungen verwalten und geplante Team-Automatisierungen pausieren. Andere Änderungen an Team-Automatisierungen nur durch Ersteller oder Admins.
- Integrationen: eigene Konten hinzufügen, verwalten und mit Einzelnen oder dem Team teilen — sowie persönliche eigene APIs und MCP-Server hinzufügen und verwalten, wenn unter Mitglieder → Einstellungen erlaubt. Nur Admins verwalten Team-APIs, Team-MCP-Server und sämtliche Teamkonten.
- Docs: Ersteller und Admins ändern Namen und Sichtbarkeit oder löschen.
- Nur Admins erstellen, importieren, bearbeiten, schalten oder löschen Teamskills, veröffentlichen [eingereichte Skills](skill-submissions.md) und schalten integrierte Skills.
- Team: [Persönliches Modell](model-selection.md) (falls freigeschaltet) frei wählen. Nur Admins ändern gemeinsame Einstellungen, übertragen Adminrechte oder löschen das Team.
- Mitgliederliste für alle. Nur Admins laden ein, verwalten Einladungen und Link, ändern Rollen, bestätigen Abteilungen, entfernen Personen und schalten im Tab Einstellungen die [Abwesenheitsvertretung](proactive-updates.md) oder die [Nutzung von Websites](use-websites.md) ein.
- Abrechnung: Alle sehen Guthaben und Tarif und können Admins um Guthaben bitten. Nur Admins wechseln Tarif, kaufen Guthaben, richten automatisches Aufladen ein und sehen Rechnungen. Nutzung zeigt Eigenverbrauch, Admins auch das ganze Team.
- Profil → Persönlicher Kontext: Bearbeiten Sie Ihre Notizen für Anfragen in diesem Team. In internen Kanälen passt Setall den Stil an, ohne private Details preiszugeben. Teammitglieder und Admins können Ihre Notizen nicht sehen. Bei aktiver Abrechnung sehen Sie Ihre Nutzung. Viele [Einstellungen ändern Sie im Chat](change-settings-in-chat.md).

## Grenzen

- Falls angeboten, öffnet **Hilfe und Feedback** unten im Menü die offizielle Slack-Community für alle Mitglieder. Ist die Einladung abgelaufen, bitten Sie den Betreiber um eine neue.
- Der Web-Chat nimmt Text und Dateien bis jeweils 100 MB an. Senden Sie Sprachnachrichten in [Chat-Apps](files-and-code.md).
- Alles, was Sie sehen, gilt für das aktuelle Team.
- Die Konsole kann WhatsApp, Telegram, iMessage oder die Slack-App nicht selbst einrichten. Das erledigt, wer Ihre Installation betreibt. Ist eine App nicht eingerichtet, sehen Mitglieder „Noch nicht verfügbar. Fragen Sie Ihren Admin“.
- Das Löschen eines Teams auf der Seite Team oder das Löschen Ihres Kontos unter Profil erfolgt sofort und endgültig und verlangt eine zweite Verifizierung. Verifizierungsmethoden, Regeln für alleinige Admins und Sperren durch die Abrechnung finden Sie unter [Daten und Datenschutz](data-and-privacy.md).

## Häufige Irrtümer

- „Admins sehen eine andere Konsole.“ Admins sehen dieselben Seiten, mit zusätzlichen Bedienelementen wie Personen einladen, Team-Einstellungen und Tarifänderungen.
- Docs listet veröffentlichte Docs. Unter [Dateien](files-and-code.md) finden und laden Sie gespeicherte Anhänge und fertige Dateien: **Teamdateien** für alle, **Nur Sie** für Ihre eigenen. Entwürfe und interne Dateien fehlen dort. Fragen Sie Setall nach Dateien an anderen Orten.
- „Wenn ich die Sprache der Konsole ändere, ändern sich die Antworten von Setall.“ Das ändert die Sprache der Konsole. Im Chat antwortet Setall in der Sprache Ihrer letzten Nachricht. Aufgaben verwenden die gewünschte Sprache. Ohne Vorgabe gilt bei einer Fortsetzung die Sprache des Chats, bei separaten persönlichen Aufgaben die der Anweisung. Teamaufgaben verwenden die Antwortsprache des Teams, sonst die Sprache der Anweisung. Text aus Skripten wird unverändert gesendet. Bei Nachrichten ohne erkennbare Sprache, etwa nur einer Zahl, einem Link, einer Datei oder einem Emoji, bleibt Setall bei der Sprache des Chats. In einem neuen Chat gilt dafür, wie für die festen Slack-Nachrichten von Setall, die Antwortsprache des Teams oder sonst Ihre eigene Spracheinstellung.
