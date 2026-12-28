---
id: data-and-privacy
title: Daten und Datenschutz
summary: Was Teammitglieder und Admins in Waka sehen können, wie Teams und persönliche Bereiche getrennt bleiben, Telemetrie-Standards bei Eigenbetrieb und wie Sie Ihr Konto oder ein Team löschen.
---

## Überblick

In [Slack](channel-slack.md) sind Gruppenverlauf, Ergebnisse und Karten gemeinsam; nur Anfragende bestätigen. Posts nennen Sie ggf. Stummschalten behält Verlauf. DM-Fragen speichern Frage, Namen und Thread bis zur Antwort, maximal 30 Tage. Empfänger entscheiden.

Privat, auch gegenüber Admins:

- Ihre Abteilung pro Team, nur im Profil/Einzelchat lesbar. **Nicht festgelegt**, Austritt, Entfernung und Löschung leeren sie. Analyse zählt Speichern/Leeren, nie den Inhalt.
- Einzelchats, persönliche Slack-Auslöser, Automatisierungen, Dateien und Erinnerungen. Letztere nur in Einzelchats. Nach Austritt können Admins offene [Webziele übernehmen](slack-goals.md).
- Nicht [geteilte Konten](connected-accounts.md) und Ihre Seite [Aktivität](activity.md).
- Anfragen, die [auf Guthaben warten](top-ups.md), für höchstens 24 Stunden. Andere sehen nur die Anzahl.

Im Team sichtbar:

- Avatar: kleines Quadrat ohne Metadaten, kein Import vom Anmeldedienst. Alle eigenen Teams sehen es angemeldet; öffentliche Docs/Einladungen behalten Initialen. Entfernen/Kontolöschung löscht es, nicht das Chat-App-Bild.
- Team-Webhooks, Automatisierungen, Dateien, Skills, Konten samt Werbung/Social Media, Gedächtnis und [Markenkit/Anweisungen](personalization-and-brand-kit.md). Privates gehört in Einzelchats.
- Docs sind teamintern, eingeschränkte nur für Ersteller, Admins und Ausgewählte. Öffentliche Links (auch nach Slack-Freigabe) öffnen für alle. Letzte Öffnungszeit ohne Leser bleibt 30 Tage, Zugriffswünsche samt Person/Entscheidung 14 Tage.
- [Websites](sites.md) zeigen freigegebene Felder eines Kontos. Auf [Websites mit Anmeldung](sites-with-sign-in.md) sehen Teammitglieder mit Zugriff alle Daten, Kunden nur ihre eigenen.
- Mitglieder zeigt Namen, E-Mails, Rollen, Beitritt und Verknüpfungsstatus für WhatsApp, Telegram und iMessage ohne Nummern oder Nutzernamen.
- Internes [Verzeichnis](team-members-and-roles.md): Namen, Mail, Slack-IDs auch außerhalb Wakas. Teams: Namen/verfügbare Mail gemeinsamer interner Räume.

## Verfügbarkeit und Voraussetzungen

Gilt in allen Chats. Dateien/Gedächtnis brauchen Speicher. Siehe Betreiberhinweis und [Antragsfristen](early-access.md). Eigenbetrieb: Telemetrie anfangs aus.

Produktanalyse zählt Nutzung, Freigaben, Zustellung und Abrechnung separat: Kategorien, Zahlen, Zeiten, keine Texte, Dateinamen oder Zugangsdaten. Entscheidungen zählen trotz Zustellfehlern; Bestätigungen nennen das Publikum.

Mit Einwilligung ordnet Waka Anmeldung, neue Abos und manuelle Aufladungen bis zu 90 Tage Google-/Meta-Anzeigenklicks zu.

## Verwendung

- Kontonutzer teilen Ihren Zugriff, etwa [SharePoint](sharepoint.md). Dateien, Erinnerungen und Docs privat halten oder teilen. „Vergiss mein Berichtsformat“ entfernt die Erinnerung.
- Automatisierungen abbrechen/löschen, eigene Docs samt Website-Daten löschen (Admins alle). Konten in Integrationen oder bestätigt im Chat trennen; persönliche Chat-Apps unter Chat-Apps oder im Einzelchat.
- Austritt im Profil oder Entfernung durch Admins unter Mitglieder löst diese drei Verknüpfungen fürs Team.
- Admins löschen unter Team mit Namenseingabe und Prüfung. Slack wird deinstalliert; exklusive Nur-Slack-Konten entfallen.
- **Profil → Konto löschen** entfernt private Daten, Automatisierungen, Konten, offene Slack-Prüfungen und unveränderte Doc-Entwürfe. Gemeinsame Docs/Skills/Chats bleiben anonym; Teams ohne weitere Konsolenmitglieder entfallen.
- Löschung ist sofort/endgültig. Prüfung: sechsstelliger Mailcode (außer Nur-WhatsApp), ohne Mail Passwort oder Login vor höchstens 15 Minuten. Bei Konten zusätzlich DELETE.

## Grenzen

- Startguthaben: Waka prüft 24 Stunden ein IP-Merkmal ohne lesbare Adresse.
- Nach Austritt/Entfernung/Kontolöschung bleibt die kleingeschriebene E-Mail als Slack-Beitrittssperre bis Wiederaufnahme/Teamlöschung. Gegen wiederholtes Startguthaben bleiben unumkehrbare Merkmale bestätigter E-Mail, Firmendomain oder Anmeldung, keine lesbaren IDs. Ebenso für belohnte Slack-Workspaces, Teams-Organisationen und Chat-Konten nach Trennung.
- Öffentlicher Slack-Verlauf: intern/in Berichten lesbar. Privater/geteilter: dort oder in Ihrer DM. Keine Zustimmung durch Verlauf.
- Die KI sieht Slack-Absendernamen. Mitglieder-E-Mails nur bei Verzeichnissuche, Admin-E-Mails auch bei Hilfe, Berechtigungen oder Kontaktfragen.
- Slack-Kanäle haben kein persönliches Gedächtnis. Interne Chats und erlaubtes [Slack Connect](channel-slack.md) nutzen Teamgedächtnis, letzteres auch schreibend. Keine Geheimnisse dort. Teamautomatisierungen haben keine Privatdateien/-konten.
- [Routinen](proactive-updates.md) lesen Teamzeitpläne/-Docs und öffentliche Waka-Kanäle; Vertretung auch ihren privaten Antwortkanal.
- WhatsApp oder iMessage trennen oder verschieben löscht den Chatverlauf. Slack-Trennung beendet Zugriff sofort und löscht [Daten](channel-slack.md) binnen 14 Werktagen.
- [Teams](channel-teams.md): Organisation, Installer, Datum gespeichert; Mitglieder geprüft. Dateien brauchen Organisationszustimmung, DM-Dateien werden nicht automatisch gespeichert. Uploads ins Postfach, angenommene Dateien zu OneDrive; Downloads mit Login, externe Entwürfe privat prüfen. Trennung/Löschung entfernt Bindungen, Listen, Auszüge und Folgeantworten. In Teams deinstallieren.
- Alleinige Admins mit Konsolenmitgliedern müssen befördern oder das Team löschen.
- Offene/aktive Stripe-Abos (auch zum Laufzeitende gekündigt) und offene Pix-Upgrades sperren Teamlöschung, auch via Konto. Erst kündigen; bei Stripe-Ausfall warten. Bestätigung beendet Bezahlvorgänge und unbezahlte Aufladungen vor erneuter Aboprüfung.
- Zugestellte Nachrichten und externe Telemetrie bleiben.
- Passwörter nur über Integrationen/private Links. [API](custom-integrations.md)-Geheimnisse bleiben verschlüsselt außerhalb des Gedächtnisses bis zur API-Löschung. [Website-Logins](use-websites.md) nur auf Wunsch speichern.

## Häufige Irrtümer

Admins sehen nicht alles. Austritt behält Teamdateien/-Docs.
