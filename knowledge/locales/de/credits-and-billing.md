---
id: credits-and-billing
title: Guthaben und Abrechnung
summary: Prüfen Sie Teamguthaben, Tarif und Verbrauch in der Abrechnung oder im Chat. Erfahren Sie, wer Details sieht, was Credits kostet und was bei null passiert.
---

## Überblick

Alle im Team teilen sich ein Prepaid-Guthaben. Modellantworten, Tools, [Sprachtranskription](files-and-code.md), Nachrichtenvorschläge, kostenpflichtige AIsa-Aufrufe (Daten, Bilder, Videos und [Social-Media-Beiträge](social-media.md) zum Selbstkostenpreis), Automatisierungen, [Agentenvorschauen](event-triggers.md), [eigene Prüfungen](proactive-updates.md) und die Prüfung [neuer Slack-Beiträge](channel-slack.md) kosten Credits. [Skripte](event-triggers.md) und ihre Vorschau sind kostenlos. Lange Chats und große Dateien kosten mehr.

Jedes Konto kann einmal Startguthaben erhalten (Gmail-Punkt- und `+`-Aliase zählen als dasselbe Konto). Bekannte Domains für Wegwerf-, Alias- und Weiterleitungsadressen sind ausgeschlossen, auch bei Apple verborgene E-Mail-Adressen. Pro IP-Adresse können innerhalb von 24 Stunden höchstens zwei neue Teams das Angebot erhalten. Bei Firmen- oder Hochschul-Domains erhält es nur die erste Person, die es einlöst. Kollegen können diesem Team weiterhin beitreten. Für öffentliche Anbieter wie Gmail oder Outlook gilt kein Domain-Limit. Betreiber können zudem ein globales Stundenlimit setzen, das neue Vergaben bei Spitzen pausiert. Sie können trotzdem ein Team erstellen. Es bleibt ohne Startguthaben, aber Ihr Konto kann das Angebot später für ein anderes Team nutzen.

Das Startguthaben verfällt nie. Selbst gehostete Instanzen schalten standardmäßig in beliebiger Reihenfolge bis zu 25 US-Dollar frei (für das gehostete setall.com gelten die Angaben auf der Preisseite und in der Team-Abrechnung):

- 2,50 US-Dollar zum Start.
- 10 US-Dollar für Slack oder Microsoft Teams (falls verfügbar), insgesamt einmal.
- 2,50 US-Dollar, wenn ein Mitglied WhatsApp, Telegram oder iMessage verbindet.
- 10 US-Dollar, wenn zwei Mitglieder ihre E-Mail bestätigt haben oder das Team ein Abo abschließt. Reine Chat-Konten ohne echte E-Mail zählen nicht.

Beim Trennen einer App oder Austritt eines Mitglieds bleibt Guthaben erhalten. Jeder Slack-Workspace, jede Teams-Organisation und jedes Chat-Konto zählt teamübergreifend einmal. Die Einrichtung zeigt alle Schritte, die Abrechnung die offenen. Betreiber können Beträge ändern oder abschalten. Das Löschen von Team oder Konto erneuert den Anspruch nicht.

## Verfügbarkeit und Voraussetzungen

Wo angeboten, gibt es mit [Early Access](early-access.md) 200 US-Dollar Guthaben, sobald Ihr Antrag angenommen ist, Sie Ihr Konto aktiviert und Ihr erstes berechtigtes Team erstellt haben. Es ersetzt alle Startstufen dieses Teams und spätere Startangebote für die Person, die es erstellt hat, nicht aber für Kollegen. Ältere Konten behalten ihren Zugang, erhalten dieses Angebot aber nicht.

Auf setall.com ist die Abrechnung aktiv. Ohne sie wird die Nutzung nicht gemessen und die Abrechnung bleibt verborgen. Externe Dienste können Kosten berechnen. Abos, Aufladungen und Rechnungen erfordern Stripe. Sonst fügt der Betreiber Guthaben hinzu.

Kostenlose Teams nutzen Claude Sonnet 5.6. Ein Upgrade auf Team schaltet die [Modellwahl](model-selection.md) samt `!fast` und `!deep` frei.

Das Hosting für [Websites mit Anmeldung](sites-with-sign-in.md) (Website und Datenbank) trägt der Betreiber ohne zusätzliche Credits – nur die Chat-Schritte zum Erstellen, Ändern oder Abfragen verbrauchen Credits. Je nach Instanz stehen diese Websites allen Teams oder Team-Tarifen offen und können pro Team begrenzt sein.

## Verwendung

- Das Kontomenü zeigt das Guthaben. Unter **Einstellungen → Abrechnung** sehen Sie Guthabenarten, Ablauf, Tarif, Verlängerung und eine Schätzung anhand der letzten 7 Tage. Admins verwalten Abos, Käufe, automatische Aufladungen und Rechnungen.
- **Nutzung** zeigt Credits, Läufe und aktive Tage für 7, 30 oder 90 Tage oder den laufenden Zeitraum (sonst 30 Tage). Die Übersicht gruppiert nach Kanal und Modell. Aktivität listet Chats und Automatisierungen, Automatisierungen jeden Auftrag mit Verbrauch. Admins sehen Teamwerte und Verbrauch pro Person, Mitglieder nur eigene Werte. Namen privater Chats und Automatisierungen anderer bleiben verborgen. Bei älteren Kosten kann der Modell- oder Auftragsname fehlen.
- **Profil → Nutzung** zeigt auch Ihre Zeiten und Modelle in diesem Team.
- Fragen Sie Setall in bestätigten internen Chats nach Guthaben, Tarif oder Nutzung. Dieselben Rechte gelten. Gemeinsame Chats verbergen private Auftragsnamen. Keine Abfrage in Slack Connect, Gastchats oder Automatisierungen.
- Start- und Preisseite wählen nur eine verfügbare Monatsmenge vor. Admins bestätigen in USD (Brasilien in BRL). E-Mail-Angebote gelten nach Anmeldung. Codes auf der Preisseite oder in der Abrechnung eingeben. Team, ersten Monat und Verlängerung prüfen. Codes gelten nur für neue Abos, manche einmal pro Team, auch bei Adminwechsel oder erneutem Abo.
- Der Team-Test bietet die kleinste Menge ohne Karte oder automatische Verlängerung. Ein Upgrade ändert den Ablauf des Tests nicht.
- Tarifguthaben wird einen Monat übertragen. Zuerst zählt das früheste Ablaufdatum, dann Aufladungen, zuletzt Gratisguthaben.
- Größere Tarife gelten sofort anteilig, kleinere ab Verlängerung. Karten und Kündigung verwalten Sie bei Stripe. Bei Kündigung enden Tarif- und Übertragsguthaben zum Periodenende. Aufladungen bleiben.
- Bitten Sie in der Abrechnung oder [im Chat](change-settings-in-chat.md) um Guthaben und bestätigen Sie. Bei aktivem Mailversand benachrichtigt Setall Admins mit bestätigter E-Mail einmal je Mitglied in 10 Minuten. Siehe [Aufladungen und Slack-Hinweise](top-ups.md).

## Grenzen

- Bei null stoppt Setall beim nächsten Schritt, auch Guthabenfragen pausieren. Admins erhalten einen Abrechnungslink (außer in Teams), Mitglieder einen Ansprechpartner. Chats laufen nach Aufladung [automatisch weiter](top-ups.md), wenn angekündigt. Die Abrechnung nennt Ihre gestoppten Anfragen und zählt fremde. Geplante Läufe entfallen mit Nachricht an den Ersteller. Pausierte Ereignisaufträge manuell fortsetzen.
- Bis 0,50 US-Dollar ohne automatische Kartenaufladung läuft nur eine Anfrage zugleich. Offene Aufträge wie Videos und geplante Beiträge reservieren Credits.
- Kostenpflichtige Anfragen können Credits vorübergehend reservieren. Wenn du nach dem Senden abbrichst, zählen nur bestätigte Kosten. Ohne Rückmeldung endet die Reservierung nach 10 Minuten. Sie löst keine Aufladung aus.
- Wenn nach dem Absenden eines Videoauftrags kein Guthaben mehr verfügbar ist, müssen Sie nicht erneut fragen. Setall sendet den Link zum fertigen Video in denselben Chat. Schlägt die Erstellung fehl, erfahren Sie, ob Guthaben für das Video abgebucht wurde. Sie brauchen weiterhin Zugriff auf den ursprünglichen Chat.
- Bei offener Verlängerung gelten 10 % der Monatsmenge (maximal 25 US-Dollar) für bis zu 7 Tage. Die Abrechnung zeigt die Frist. Zahlung stellt Rest und Laufzeit wieder her, sonst verfällt das vorläufige Guthaben. Teilweise Erstattungen oder Streitfälle begrenzen den Rest auf den unbetroffenen Anteil. Bei vollständigen sowie stornierten oder uneinbringlichen Rechnungen entfällt er.
- Ein offenes oder aktives Stripe-Abo oder unbezahltes Pix-Upgrade blockiert die Teamlöschung, auch über das einzige Adminkonto. Zuerst in der Abrechnung kündigen. Siehe [Datenschutz](data-and-privacy.md).
- Standardpause nach 25 Minuten. Genehmigen Sie die Fortsetzung oder stoppen Sie. Modellkostenlimits je Anfrage und Gespräch sind zunächst aus. Betreiber können das ändern. [Freigaben](approvals.md) gewähren weder Guthaben noch kostenpflichtige Abfragen.

## Häufige Irrtümer

Nur Admins kaufen Credits. Mitglieder können darum bitten und Setall kann Admins informieren. Das Guthaben gilt für alle.
