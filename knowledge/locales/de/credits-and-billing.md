---
id: credits-and-billing
title: Guthaben und Abrechnung
summary: Prüfen Sie Teamguthaben, Tarif und Verbrauch in der Abrechnung oder im Chat. Erfahren Sie, wer Details sieht, was Credits kostet und was bei null passiert.
---

## Überblick

Alle im Team teilen sich ein Prepaid-Guthaben. Modellantworten, Tools, WhatsApp-Transkriptionen, Nachrichtenvorschläge, kostenpflichtige AIsa-Aufrufe (Daten, Bilder, Videos und [Social-Media-Beiträge](social-media.md) zum Selbstkostenpreis), Automatisierungen, [Agentenvorschauen](event-triggers.md), [eigene Prüfungen](proactive-updates.md) und die Prüfung [neuer Slack-Beiträge](channel-slack.md) kosten Credits. [Skripte](event-triggers.md) und ihre Vorschau sind kostenlos. Lange Chats und große Dateien kosten mehr.

Startguthaben gilt einmal pro Konto samt Gmail-Punkt- und `+`-Aliasen. Wegwerf-, Alias- und Weiterleitungsdomains sind ausgeschlossen. Maximal zwei Teams pro IP in 24 Stunden. Pro Firmen- oder Hochschuldomain erhält es die erste Person; Kollegen treten bei. Öffentliche Mailanbieter haben kein Domainlimit. Das Stundenlimit kann Vergaben pausieren: Teams entstehen ohne späteren Anspruch; das Konto kann das Angebot für ein anderes Team nutzen.

Das Startguthaben verfällt nie. Selbst gehostete Instanzen schalten standardmäßig in beliebiger Reihenfolge bis zu 25 US-Dollar frei (für das gehostete openwaka.com gelten die Angaben auf der Preisseite und in der Team-Abrechnung):

- 2,50 US-Dollar zum Start.
- 10 US-Dollar für Slack oder Microsoft Teams (falls verfügbar), insgesamt einmal.
- 2,50 US-Dollar, wenn ein Mitglied WhatsApp, Telegram oder iMessage verbindet.
- 10 US-Dollar, wenn zwei Mitglieder ihre E-Mail bestätigt haben oder das Team ein Abo abschließt. Reine Chat-Konten ohne echte E-Mail zählen nicht.

Beim Trennen einer App oder Austritt eines Mitglieds bleibt Guthaben erhalten. Jeder Slack-Workspace, jede Teams-Organisation und jedes Chat-Konto zählt teamübergreifend einmal. Die Einrichtung zeigt alle Schritte, die Abrechnung die offenen. Betreiber können Beträge ändern oder abschalten. Das Löschen von Team oder Konto erneuert den Anspruch nicht.

## Verfügbarkeit und Voraussetzungen

Wo angeboten, gewährt [Early Access](early-access.md) 200 $ nach Zusage, Kontoaktivierung und Erstellung des ersten berechtigten Teams. Er ersetzt dessen Startstufen und spätere Starterangebote des Gründers, nicht der Kollegen. Ältere Konten behalten Zugang ohne dieses Angebot.

Auf openwaka.com ist die Abrechnung aktiv. Sonst bleiben Verbrauchsmessung und Abrechnung aus; externe Kosten sind möglich. Abos, Käufe und Rechnungen brauchen Stripe, sonst vergibt der Betreiber Guthaben.

Kostenlose Teams nutzen Sonnet 5.6; Team schaltet die [Modellwahl](model-selection.md), `!fast` und `!deep` frei.

Das Hosting für [Websites mit Anmeldung](sites-with-sign-in.md) (Website und Datenbank) trägt der Betreiber ohne zusätzliche Credits – nur die Chat-Schritte zum Erstellen, Ändern oder Abfragen verbrauchen Credits. Je nach Instanz stehen diese Websites allen Teams oder Team-Tarifen offen und können pro Team begrenzt sein.

## Verwendung

- Das Kontomenü zeigt das Guthaben. Unter **Einstellungen → Abrechnung** sehen Sie Guthabenarten, Ablauf, Tarif, Verlängerung und eine Schätzung anhand der letzten 7 Tage. Admins verwalten Abos, Käufe, automatische Aufladungen und Rechnungen.
- **Nutzung** zeigt Credits, Läufe und aktive Tage für 7/30/90 Tage oder den Abrechnungszeitraum, sonst 30 Tage. Übersicht nach Kanal/Modell, Aktivität nach Chat/Automatisierung, Automatisierungen nach Auftrag. Admins sehen Team- und Personenwerte, Mitglieder eigene. Fremde private Namen bleiben verborgen; bei alten Kosten fehlen teils Modell/Auftrag.
- **Profil → Nutzung** zeigt auch Ihre Zeiten und Modelle in diesem Team.
- Fragen Sie Waka in bestätigten internen Chats nach Guthaben, Tarif oder Nutzung. Dieselben Rechte gelten. Gemeinsame Chats verbergen private Auftragsnamen. Keine Abfrage in Slack Connect, Gastchats oder Automatisierungen.
- Start- und Preisseite wählen eine Monatsmenge vor. Admins bestätigen in USD, in Brasilien BRL. E-Mail-Angebote gelten nach Anmeldung. Codes unter Preise oder Abrechnung eingeben; Team, Erstmonat und Verlängerung prüfen. Nur neue Abos, teils einmal pro Team trotz Adminwechsel oder Neuabo.
- Der Team-Test bietet die kleinste Menge ohne Karte oder automatische Verlängerung. Ein Upgrade ändert den Ablauf des Tests nicht.
- Tarifguthaben wird einen Monat übertragen. Zuerst zählt das früheste Ablaufdatum, dann Aufladungen, zuletzt Gratisguthaben.
- Größere Tarife gelten sofort anteilig, kleinere ab Verlängerung. Karten und Kündigung verwalten Sie bei Stripe. Bei Kündigung enden Tarif- und Übertragsguthaben zum Periodenende. Aufladungen bleiben.
- Bitten Sie in der Abrechnung oder [im Chat](change-settings-in-chat.md) um Guthaben und bestätigen Sie. Bei aktivem Mailversand benachrichtigt Waka Admins mit bestätigter E-Mail einmal je Mitglied in 10 Minuten. Siehe [Aufladungen und Slack-Hinweise](top-ups.md).

## Grenzen

- Bei null stoppen alle Anfragen beim nächsten Schritt. Admins erhalten einen Abrechnungslink (außer Teams), Mitglieder einen Ansprechpartner. Chats [laufen nach Aufladung weiter](top-ups.md), wenn angekündigt. Abrechnung nennt eigene gestoppte Anfragen und zählt fremde. Geplante Läufe entfallen mit Nachricht an den Ersteller; pausierte Ereignisse manuell fortsetzen.
- Bis 0,50 US-Dollar ohne automatische Kartenaufladung läuft nur eine Anfrage zugleich. Offene Aufträge wie Videos und geplante Beiträge reservieren Credits.
- Bei offener Verlängerung gelten 10 % der Monatsmenge (maximal 25 US-Dollar) für bis zu 7 Tage. Die Abrechnung zeigt die Frist. Zahlung stellt Rest und Laufzeit wieder her, sonst verfällt das vorläufige Guthaben. Teilweise Erstattungen oder Streitfälle begrenzen den Rest auf den unbetroffenen Anteil. Bei vollständigen sowie stornierten oder uneinbringlichen Rechnungen entfällt er.
- Ein offenes oder aktives Stripe-Abo oder unbezahltes Pix-Upgrade blockiert die Teamlöschung, auch über das einzige Adminkonto. Zuerst in der Abrechnung kündigen. Siehe [Datenschutz](data-and-privacy.md).
- Standardpause nach 25 Minuten. Genehmigen Sie die Fortsetzung oder stoppen Sie. Modellkostenlimits je Anfrage und Gespräch sind zunächst aus. Betreiber können das ändern. [Freigaben](approvals.md) gewähren weder Guthaben noch kostenpflichtige Abfragen.

## Häufige Irrtümer

Nur Admins kaufen Credits; Mitglieder bitten darum, Waka informiert Admins. Alle teilen das Guthaben.
