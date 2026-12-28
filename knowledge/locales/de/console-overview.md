---
id: console-overview
title: Die Waka-Konsole
summary: Ein Rundgang durch die Waka-Web-Konsole: jede Seite der Seitenleiste und der Einstellungen, in welcher Sprache Waka antwortet und welche Einstellungen nur Team-Admins ändern können.
---

## Überblick

Im Browser chatten; Seitenleiste für Arbeit, Optionen unten für Einstellungen. Schmale Desktopleiste: Abläufe = Automatisierungen, Tools = Integrationen. Am Handy: Zahnrad neben Ihrem Namen.

- Chat: Ihr privater Webchat im aktuellen Team.
- [Aktivität](activity.md): offene Freigaben und unvollständige Zeitpläne.
- [Ziele](slack-goals.md): Ergebnisse, an denen Waka über mehrere Tage arbeitet.
- Chat-Apps: WhatsApp, Telegram oder iMessage verbinden und den Slack- oder Teams-Chat des Teams öffnen.
- [Automatisierungen](scheduled-tasks.md): eigene/Teamaufträge filtern, Zeitpläne im Kalender; aus [Vorlagen](automation-templates.md) oder frei erstellen. Zeitpläne bearbeiten, kopieren, pausieren, fortsetzen, abbrechen; Ereignisse pausieren, fortsetzen, löschen. **Wenn etwas passiert**: [Webhooks](event-triggers.md). Apps/Slack/[Webseiten](watch-pages.md) im Chat; [Routinen](proactive-updates.md) zeigt Wakas Prüfungen.
- Integrationen: Konten, Zugriff, APIs und MCP. Admins verbinden [Werbe-](ad-campaigns.md) und [Social-Konten](social-media.md) auch im Chat.
- Docs: veröffentlichte Team-Docs, [Websites](sites.md) und [Websites mit Anmeldung](sites-with-sign-in.md) suchen, filtern, öffnen, herunterladen oder teilen.
- Skills ansehen/herunterladen, Admins sehen letzte Nutzung. **Meine Präferenzen**: persönliche Erinnerungen und Profilnotizen.

Einstellungen:

- Team: Name, Bild, Zeitzone, Wakas Chatname und Antwortsprache, [Stil, Anweisungen und Markenkit](personalization-and-brand-kit.md).
- Mitglieder: Rollen, Beitrittsdatum und verknüpfte Chat-Apps.
- Abrechnung: falls aktiv, Guthaben, Tarif und [unterbrochene Anfragen](top-ups.md).
- Profil: Name, Mail, Sprache (DE/EN/ZH/PT-BR), Zeitzone, Teams, ggf. Microsoft verbinden, [Website-Logins](use-websites.md) entfernen, austreten, Konto löschen, abmelden.

Neue Teams beginnen bei der Einrichtung; genehmigte Bewerber starten im Chat. Bei verpflichtender Einrichtung müssen Admins erst eine Chat-App und ein Tool verbinden, um Arbeitsseiten freizuschalten. **Einrichten** in der Seitenleiste zeigt Fortschritt und Credits; freiwillige Einrichtung lässt sich mit × ausblenden. Siehe [Erste Schritte](getting-started.md).

## Verfügbarkeit und Voraussetzungen

Alle Konsolenmitglieder sehen alle Seiten. Teams-only: ggf. **Mit Microsoft Teams fortfahren**. Slack-only: Slack-Anmeldung oder Einladung. Chat-Apps/Abrechnung brauchen Einrichtung, eigene APIs/MCP keinen Katalog.

Oben Teams wechseln oder erstellen, nach den Regeln für [Early Access](early-access.md). Ihr Bild öffnet ggf. Guthaben, Profil, Sprache und Abmeldung.

## Verwendung

- Profil → Abteilung: nur selbst lesen/ändern, auch im Einzelchat. Sofort gespeichert, **Nicht festgelegt** leert sie. Keine Zugriffsänderung.
- Profil → Avatar: PNG/JPEG/WebP/GIF bis 10 MB und 40 Millionen Pixel; mittiger Quadratausschnitt, bei Animationen erstes Bild. Alle eigenen Teams sehen es angemeldet. **Entfernen** stellt die Initiale wieder her. Siehe [Datenschutz](data-and-privacy.md).
- Chat-Apps: Eigene Konten selbst verbinden oder trennen. Nur Admins verbinden das Slack des Teams. Einstellungen und Trennen stehen bei jeder App unter **Verwalten**.
- Waka-Admins mit Microsoft-Teams- oder globalen Adminrechten verbinden [Teams](channel-teams.md), laden das Paket und richten den Bot ein. Installation/Update braucht Nachrichtenzustimmung; private Dateien brauchen die persönliche App. Admins steuern Dateien, Zugriff, Modelle und automatischen Beitritt (anfangs an; Abschalten behält Mitglieder).
- Eigene Automatisierungen verwalten und geplante Team-Automatisierungen pausieren. Andere Änderungen an Team-Automatisierungen nur durch Ersteller oder Admins.
- Integrationen: eigene Konten hinzufügen, verwalten und mit Einzelnen oder dem Team teilen. Nur Admins verwalten eigene APIs, MCP-Server und sämtliche Teamkonten.
- Docs: Ersteller und Admins ändern Namen und Sichtbarkeit oder löschen.
- Nur Admins erstellen, importieren, bearbeiten, schalten oder löschen Teamskills, veröffentlichen [eingereichte Skills](skill-submissions.md) und schalten integrierte Skills.
- Team: [Persönliches Modell](model-selection.md) (falls freigeschaltet) frei wählen. Nur Admins ändern gemeinsame Einstellungen, übertragen Adminrechte oder löschen das Team.
- Mitglieder: für alle sichtbar; nur Admins verwalten Personen, Rollen, Einladungen und [Vertretung](proactive-updates.md)/[Websites](use-websites.md) im Einstellungstab.
- Abrechnung: alle sehen Tarif/Guthaben und bitten um Credits; nur Admins kaufen, wechseln Tarif, verwalten Autoaufladung/Rechnungen. Nutzung zeigt eigene Werte, Admins auch Teamwerte.
- Profil → Persönlicher Kontext: private Teamnotizen bearbeiten. Interne Kanäle nutzen nur den Stil; Kollegen und Admins sehen keine Notizen. Nutzung erscheint bei aktiver Abrechnung. Viele [Einstellungen gehen im Chat](change-settings-in-chat.md).

## Grenzen

- Falls angeboten, öffnet **Hilfe und Feedback** unten im Menü die offizielle Slack-Community für alle Mitglieder. Ist die Einladung abgelaufen, bitten Sie den Betreiber um eine neue.
- Der Web-Chat nimmt Text und angehängte Dateien mit jeweils bis zu 100 MB an. Sprachaufnahmen werden nur in WhatsApp transkribiert.
- Sie sehen nur das aktuelle Team.
- Der Betreiber richtet Chat-Apps ein. Sonst steht dort „Noch nicht verfügbar. Fragen Sie Ihren Admin“.
- Team- und Kontolöschung sind sofort, endgültig und brauchen eine zweite Prüfung. Siehe [Datenschutz](data-and-privacy.md) für Admin- und Abrechnungssperren.

## Häufige Irrtümer

- Admins sehen dieselben Seiten mit mehr Rechten.
- Docs listet Veröffentlichungen. [Dateien](files-and-code.md) zeigt fertige Dateien und Anhänge unter **Teamdateien** oder **Nur Sie**, keine Entwürfe/internen Dateien. Andere bei Waka anfragen.
- Die Konsolensprache ändert keine Antworten: Chat folgt der letzten Nachricht, Fortsetzungen der Chatsprache. Separate und Teamautomatisierungen nehmen die Teamantwortsprache, sonst die Auftragssprache. Skripttext bleibt unverändert. Sprachlose Nachrichten behalten die Chatsprache; neue Chats und feste Slack-Texte nehmen die Teamsprache, sonst Ihre Einstellung.
