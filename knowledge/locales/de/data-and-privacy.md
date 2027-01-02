---
id: data-and-privacy
title: Daten und Datenschutz
summary: Was Teammitglieder und Admins in Setall sehen können, wie Teams und persönliche Bereiche getrennt bleiben, Telemetrie-Standards bei Eigenbetrieb und wie Sie Ihr Konto oder ein Team löschen.
---

## Überblick

In [Slack](channel-slack.md)-Kanälen und Gruppen-DMs teilt das Team standardmäßig Threadverlauf und Toolergebnisse. Alle sehen Karten, nur Anfragende bestätigen. Beiträge anderswo zeigen ggf. Ihren Namen. Stummschalten behält den Verlauf. Lassen Sie Setall aus einem Kanal-Thread jemanden per DM etwas fragen, speichert Setall die Frage, beide Namen und den Ort des Threads bis zu 30 Tage oder bis zur Antwort. Über das Senden der Antwort entscheidet die gefragte Person.

Auch ohne Erwähnung kann Setall pro Slack-Kanal, dem sie beigetreten ist, bis zu 20 Hauptbeiträge speichern. In öffentlichen internen Kanälen kommen bis zu 20 Antworten pro Kanal hinzu, höchstens 3 pro Thread, auch in älteren Threads. Diese Kopien sind verschlüsselt und werden nach 24 Stunden gelöscht.

Privat, auch gegenüber Admins:

- Ihre optionale Abteilung pro Team, lesbar im Profil oder im Einzelchat. Nicht festgelegt leert das Feld. Austritt, Entfernung sowie Konto- oder Teamlöschung löschen die Angabe ebenfalls. Die Nutzungsanalyse zählt Speichern und Leeren, nie die gewählte Abteilung.
- Einzelchats, persönliche Slack-Auslöser, Automatisierungen, Dateien und Gedächtnis. Nur Einzelchats nutzen persönliche Erinnerungen. Verlassen Sie das Team, können Admins Ihre offenen Webziele lesen und [übernehmen](slack-goals.md).
- Nicht [geteilte Konten](connected-accounts.md) und Ihre Seite [Aktivität](activity.md).
- Anfragen, die [auf Guthaben warten](top-ups.md), für höchstens 24 Stunden. Andere sehen nur die Anzahl.

Im Team sichtbar:

- Ihr gewähltes Profilbild in allen Ihren Teams in der angemeldeten Web-App. Setall speichert nur eine kleine quadratische Kopie ohne Dateimetadaten wie Standort. Bilder von Anmeldediensten werden nicht übernommen. Öffentliche Docs und Einladungen behalten Ihre Initiale. Entfernen Sie das Bild im Profil oder löschen Sie Ihr Konto, um die Kopie zu löschen. Ihr Bild in Chat-Apps bleibt unverändert.
- Team-Webhooks, Team-Automatisierungen, Dateien, Skills, verbundene Konten, Werbe- und Social-Media-Konten, Gedächtnis, [Anweisungen und Markenkit](personalization-and-brand-kit.md). Persönliche Wünsche gehören in den Privatchat.
- Docs sind standardmäßig teamintern. Setall merkt sich 30 Tage lang, wann ein Doc zuletzt geöffnet wurde, aber nie, von wem, und 14 Tage lang, wer Zugriff angefragt hat und wie entschieden wurde. Eingeschränkte Docs sehen nur die erstellende Person, Admins und ausgewählte Mitglieder. Öffentliche Links, auch nach Slack-Freigabe, erlauben allen das Lesen.
- [Websites](sites.md) zeigen freigegebene Felder eines Kontos. Auf [Websites mit Anmeldung](sites-with-sign-in.md) sehen Teammitglieder mit Zugriff alle Daten, Kunden nur ihre eigenen.
- Mitglieder zeigt Namen, E-Mails, Rollen, Beitritt und Verknüpfungsstatus für WhatsApp, Telegram und iMessage ohne Nummern oder Nutzernamen.
- Das [Verzeichnis](team-members-and-roles.md) zeigt in geprüften internen Chats und Automatisierungen Namen, E-Mails und Slack-IDs auch von Vollmitgliedern außerhalb Setalls. In Teams nur Namen und verfügbare E-Mails aus internen Kanälen und Gruppenchats, in denen Sie und Setall Mitglied sind.

## Verfügbarkeit und Voraussetzungen

Gilt in allen Chats. Dateien und Gedächtnis brauchen Speicher. Es gilt der Datenschutzhinweis von setall.com bzw. des eigenen Betreibers. Bei eigener Installation sind Analyse und Telemetrieexport standardmäßig aus. Wie lange Early-Access-Anträge gespeichert werden, steht unter [Early Access](early-access.md).

Produktanalyse erfasst Teamnutzung, Freigaben, Zustellung und Abrechnung getrennt von Ablaufprotokollen. Nur Kategorien, Zahlen und Zeiten, keine Chattexte, Dateinamen oder Zugangsdaten. Entscheidungen zählen auch bei Zustellfehlern. Speicherbestätigungen dürfen den Empfängerkreis ohne vertrauliche Inhalte nennen.

Mit Einwilligung kann Setall Anmeldung, neue Abos und manuelle Aufladungen bis zu 90 Tage einem Google- oder Meta-Anzeigenklick zuordnen.

## Verwendung

- Private Dateien, Erinnerungen und Konten unter Integrationen nutzen oder Dateien, Erinnerungen, Docs und Konten teilen. Wer Ihr Konto nutzt, sieht dort, was Sie sehen, zum Beispiel in [SharePoint](sharepoint.md). „Vergiss mein Berichtsformat“ entfernt die Erinnerung überall, wo sie gilt.
- Automatisierungen abbrechen oder löschen, eigene Docs samt Website-Daten löschen (Admins alle), eigene Konten in Integrationen oder nach Bestätigung im Chat trennen. WhatsApp, Telegram und iMessage unter Chat-Apps oder im Einzelchat trennen.
- Austritt im Profil oder Entfernung durch Admins unter Mitglieder löst diese drei Verknüpfungen fürs Team.
- Als Admin unter Team Team löschen wählen, Namen eingeben und bestätigen. Slack wird deinstalliert. Ausschließlich diesem Team zugehörige reine Slack-Konten entfallen.
- Im Profil Konto löschen wählen, Folgen prüfen und bestätigen. Verbleibende Teams und Teams, die Sie schon verlassen haben, löschen private Chats, Dateien, Erinnerungen, Automatisierungen, Verbindungen, offene Slack-Prüfungen und unveränderte Doc-Entwürfe. Geteilte Docs, Skills und Gruppenchats bleiben anonym. Teams ohne weiteres Konsolenmitglied werden gelöscht. Wenn Sie sich nicht anmelden können, hilft die Seite **Konto löschen** unten auf setall.com.
- Das Konto oder Team wird sofort und endgültig gelöscht. Wenn sich Dateien oder Erinnerungen nicht sofort löschen lassen, versucht Setall es im Hintergrund erneut. Prüfung mit sechsstelligem E-Mail-Code (außer reinen WhatsApp-Konten), ohne Mail per hinterlegtem Passwort oder Anmeldung in den letzten 15 Minuten (bei Konten zusätzlich DELETE eingeben).

## Grenzen

- Für Startguthaben prüft Setall 24 Stunden lang ein Merkmal der IP-Adresse. Es enthält keine lesbare Adresse.
- Nach Entfernung, Austritt oder Kontolöschung bleibt Ihre kleingeschriebene E-Mail bis Wiederaufnahme oder Teamlöschung zur Sperre des automatischen Slack-Beitritts. Bei Startguthaben bleibt nur zur Vermeidung doppelter Ansprüche ein unumkehrbares Merkmal der bestätigten E-Mail, der Firmen-Domain oder der Anmeldung, keine Adresse oder Anmelde-ID dafür. Dasselbe gilt nach dem Trennen für den Slack-Workspace, die Microsoft-Teams-Organisation und die Chat-Konten, die Guthaben freigeschaltet haben.
- Öffentliche Slack-Verläufe können in internen Chats und Berichten erscheinen. Private und geteilte Kanäle können Sie und Setall als Mitglieder dort, in Ihrer Einzel-DM, im privaten Webchat oder in Webzielen lesen, die nur Sie sehen und die nur Ihnen berichten. Der Verlauf erteilt keine Freigabe.
- Die KI sieht Slack-Absendernamen. Mitglieder-E-Mails nur bei Verzeichnissuche, Admin-E-Mails auch bei Hilfe, Berechtigungen oder Kontaktfragen.
- Slack-Kanäle verwenden kein persönliches Gedächtnis. In freigegebenen [Slack-Connect-Kanälen](channel-slack.md) können Mitglieder Teamdateien, Teamgedächtnis und Team-Skills nutzen. Externe und ihre Automatisierungen haben darauf keinen Zugriff, können aber neu erstellte Dateien senden. Auch interne Chats lesen das Teamgedächtnis. Privates weglassen. Team-Automatisierungen laufen ohne persönliche Dateien oder Konten.
- [Systemroutinen](proactive-updates.md) lesen nur geplante Team-Automatisierungen, Team-Docs und öffentliche Slack-Kanäle oder Teams-Standardkanäle mit Setall. Die Abwesenheitsvertretung kann auch den privaten Kanal lesen, in dem sie antwortet. Heartbeat liest außerdem im Web und sendet dabei Suchbegriffe an einen Suchdienst.
- WhatsApp oder iMessage trennen oder verschieben löscht den Chatverlauf. Slack-Trennung beendet Zugriff sofort und löscht [Daten](channel-slack.md) binnen 14 Werktagen.
- [Teams](channel-teams.md) erfasst Organisation, installierende Person und Datum. Setall prüft Kanalmitglieder im installierten Team. Direktes Dateilesen braucht organisationsweite Zustimmung. DM-Dateien werden nicht automatisch gespeichert. Uploads gehen ins Postfach, angenommene Dateien zu OneDrive. Downloads erfordern Anmeldung, externe Entwürfe private Prüfung. Teams zu trennen oder das Team zu löschen entfernt Verknüpfungen, Zugriffslisten, Auszüge und Folgeantworten. In Teams deinstallieren.
- Letzte Admins mit weiteren Konsolenmitgliedern müssen vor Kontolöschung jemanden befördern oder das Team löschen.
- Teamlöschung, auch per Einzelkontolöschung, blockiert bei offenen oder aktiven Stripe-Abos (auch zum Laufzeitende gekündigt) oder unbezahlten Pix-Upgrades. Zuerst unter Abrechnung kündigen. Bei Stripe-Ausfall später versuchen. Bestätigung beendet offene Bezahlvorgänge und storniert unbezahlte Aufladungen vor erneuter Aboprüfung.
- Bereits an Slack, WhatsApp, Telegram oder iMessage gesendete Nachrichten und externe Telemetrie kann Setall nicht löschen.
- Passwörter nur über Integrationen oder private Links eingeben. [API](custom-integrations.md)-Zugangsdaten bleiben verschlüsselt außerhalb des Gedächtnisses und werden mit der API gelöscht. [Website-Anmeldungen](use-websites.md) bleiben nur erhalten, wenn Sie das wählen.

## Häufige Irrtümer

- „Admins sehen alles.“ Nein. Sie verwalten Teameinstellungen, gemeinsame Ressourcen und Ziele ausgeschiedener Mitglieder.
- „Beim Austritt verschwinden meine Teamdateien.“ Nein. Geteilte Dateien und Docs bleiben beim Team.
- „Teams teilen Daten.“ Nein. Teams bleiben getrennt.
