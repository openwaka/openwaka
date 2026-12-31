---
id: proactive-updates
title: Proaktive Updates und Abwesenheitsvertretung
summary: Wann Setall in Slack oder Teams von sich aus schreibt, wie Admins die Systemroutinen pausieren oder einschalten und wie Setall Sachfragen für abwesende Teammitglieder beantwortet.
---

## Überblick

Diese drei Funktionen sind unabhängig von [Antworten ohne @Erwähnung](channel-slack.md). Die Vertretung hat Vorrang.

- **Heartbeat** sucht nach blockierter Arbeit: eine geplante Team-Automatisierung, die immer wieder fehlschlägt, eine Frage, die niemand beantwortet hat, oder ein Doc, das laut neueren Nachrichten veraltet ist. Bevor Setall schreibt, schlägt Setall nach, was sich klären lässt, etwa eine fehlende Tatsache im Web, und nennt das Ergebnis.
- **Wiederkehrende Arbeit erkennen** (Workflow Discovery) sucht nach Arbeit, die jemand immer wieder von Hand erledigt, etwa einen Bericht an jedem Freitag. Setall teilt dieser Person mit, was aufgefallen ist, und bietet an, das zu übernehmen.
- **Abwesenheitsvertretung** beantwortet eine Sachfrage im Thread, wenn das erwähnte Teammitglied abwesend ist. Sie ist aus, bis ein Admin sie einschaltet.

Die meisten Prüfungen enden ohne Nachricht. Setall schreibt nur, wenn es etwas Konkretes gibt.

## Verfügbarkeit und Voraussetzungen

Heartbeat und „Wiederkehrende Arbeit erkennen“ gibt es in [Slack](channel-slack.md) und [Teams](channel-teams.md), die Vertretung nur in Slack. Alle drei verbrauchen Teamguthaben, auch wenn eine Prüfung ohne Nachricht endet. Ist das Guthaben aufgebraucht, pausieren sie, bis wieder Guthaben da ist.

Heartbeat und „Wiederkehrende Arbeit erkennen“ heißen zusammen Systemroutinen. Heartbeat ist in jedem Team mit Slack oder Teams an, bis ein Admin die Routine pausiert. „Wiederkehrende Arbeit erkennen“ ist aus, bis ein Admin sie einschaltet. Alle im Team können sie sehen. Nur Admins können sie einschalten, pausieren, fortsetzen oder die Vertretung einschalten.

Setall liest geplante Team-Automatisierungen, Team-Docs und die öffentlichen internen Slack-Kanäle, denen Setall beigetreten ist. In Teams bleibt jede Prüfung in einem einzigen Teams-Team: Sie liest dessen Standardkanäle und schreibt nur dort oder an dessen Mitglieder. Die nächste geht in ein anderes Team, in dem jemand geschrieben hat. Für die Vertretung kann Setall auch den privaten Kanal lesen, in dem die Frage gestellt wurde. Wenn Slack den Abruf begrenzt, können Prüfungen [gespeicherte Nachrichten](data-and-privacy.md) nutzen, auch neue Antworten in älteren Threads. Frühere Nachrichten können fehlen.

## Verwendung

1. Routinen ansehen: Öffnen Sie „Automatisierungen“ und wählen Sie „Systemroutinen“. Jede Zeile zeigt die nächste Prüfung oder warum die Routine nicht läuft.
2. Admins können eine Routine in der jeweiligen Zeile einschalten, pausieren oder fortsetzen. Die Pause stoppt weitere Nachrichten auch bei einer laufenden Prüfung. Nur ein Admin kann eine manuelle Pause aufheben.
3. Ein Angebot annehmen: Antworten Sie im selben Thread oder in der Direktnachricht, zum Beispiel „Ja, bitte einrichten.“ Setall fragt nach, was noch offen ist, etwa Uhrzeit oder Kanal, und richtet die Automatisierung dann ein. Ohne Ihr Ja wird nichts eingerichtet. Postet sie außerhalb des Teams oder enthält sie kostenpflichtige Abfragen oder vorab freigegebene Schritte, braucht sie zusätzlich [Ihre Freigabe](approvals.md). Siehe [Automatisierungen](scheduled-tasks.md).
4. Vertretung einschalten (Admins): Öffnen Sie unter „Einstellungen → Mitglieder“ den Tab „Einstellungen“ und aktivieren Sie „Abwesende Teammitglieder vertreten“. Admins können beide Einstellungen auch [im Chat](change-settings-in-chat.md) ändern.
5. Sich vertreten lassen: Setzen Sie einen Slack-Status, der Ihre Abwesenheit zeigt, etwa „Urlaub“, „Out of office“ oder 🌴. Erwähnt Sie jemand in einem Kanal, kann Setall im Thread antworten. Die Antwort nennt Ihren Namen, verlinkt die Quelle und weist darauf hin, dass Setall nichts für Sie freigeben oder entscheiden kann.
6. Zurückkommen: Entfernen Sie den Status. Nach Ihrer nächsten Nachricht in einem Kanal, in dem Setall ist, erhalten Sie eine Direktnachricht mit Links zu bis zu fünf Threads, die Setall in den letzten 30 Tagen beantwortet hat.

Wann geprüft wird, in der Zeitzone des Teams oder, wenn keine festgelegt ist, in der Zeitzone der Person, die Slack oder Teams verbunden hat:

- Heartbeat prüft montags bis freitags gegen 9:00 und 15:00 Uhr. Hat seit der letzten Prüfung niemand geschrieben, fällt die nächste aus.
- „Wiederkehrende Arbeit erkennen“ läuft zum ersten Mal innerhalb von etwa zwei Werktagen nach dem Einschalten. Nach jedem Angebot wartet Setall länger: 5, 10, dann 20 Werktage.
- Prüfungen mit über einer Stunde Verspätung entfallen. Ohne öffentlichen Kanal entfallen sie ebenfalls, außer bei Heartbeat mit einer Team-Automatisierung. Entfallene Prüfungen verbrauchen kein Guthaben.

Wenn es im Team ruhig wird:

- In einem Slack-Workspace mit ein oder zwei Personen pausieren beide Routinen nach drei ruhigen Tagen, jedoch nicht in den ersten vier Tagen. Ein Admin kann sie fortsetzen.
- Im kostenlosen Tarif enden die Prüfungen nach 21 Tagen ohne Nachrichten und beginnen wieder, sobald jemand schreibt. Nach 84 Tagen pausieren die Routinen und laufen mit der nächsten Nachricht von selbst weiter.

## Grenzen

- Eine Prüfung sendet höchstens eine Kanalnachricht und fünf Direktnachrichten. Jede Direktnachricht betrifft nur die eigene Arbeit der Person. Ein Kanal erhält durch diese Prüfungen höchstens eine Nachricht am Tag. Geht es um etwas, das jemand geschrieben hat, antwortet Setall in diesem Thread.
- Heartbeat kann im Web suchen, öffentliche Seiten öffnen und prüfen, ob eine Domain registriert ist. Suchbegriffe gehen an einen Suchdienst. Setall ist angewiesen, Kunden, Personen, interne Projekte und Zahlen wegzulassen. Ein Name, den Sie öffentlich verwenden möchten, kann für sich allein gesucht werden. Setall öffnet nur Seiten aus Suchergebnissen oder solche, die in Ihren Nachrichten und Docs stehen.
- Systemroutinen lesen nie private Kanäle, Direktnachrichten, Kanäle mit Gästen oder anderen Unternehmen, Teams-Kanäle mit `follow-ups off`, persönliche Automatisierungen, private Dateien oder das persönliche Gedächtnis.
- Bei einer Prüfung oder Vertretung erstellt Setall keine Automatisierungen, bearbeitet keine Docs und ändert nichts in anderen Apps. Endet die Arbeit mit etwas Sensiblem, etwa E-Mails an Kunden oder Zahlungen, bietet Setall einen Entwurf an, den eine Person prüft.
- Die Vertretung nennt nur Fakten aus Team-Docs oder Kanalnachrichten. Bei Freigaben, Entscheidungen, Meinungen, Zusagen und vertraulichen Themen oder ohne Quelle schweigt Setall.
- Setall antwortet pro Thread einmal und nur, wenn die Nachricht genau ein abwesendes Teammitglied und sonst niemanden erwähnt. In Direktnachrichten, Gruppennachrichten und Kanälen mit Gästen oder anderen Unternehmen gibt es keine Vertretung. Hat die abwesende Person schon geantwortet, hält Setall sich heraus.
- Wird eine Prüfung unterbrochen, wiederholt Setall sie nicht. Es geht mit der nächsten weiter.

## Häufige Irrtümer

- „Setall ist still, also ist etwas kaputt.“ Stille ist das normale Ergebnis. Unter „Systemroutinen“ sehen Sie die nächste Prüfung. Steht dort, dass Setall in keinem öffentlichen Slack-Kanal ist, kann ein Admin „Zu Channels hinzufügen“ wählen.
- „Systemroutinen sind meine Automatisierungen.“ Nein. Uhrzeit und Anweisungen lassen sich nicht ändern. Für einen festen Bericht erstellen Sie eine [Automatisierung](scheduled-tasks.md).
- „Setall kann etwas freigeben, während eine Führungskraft fehlt.“ Nein. Setall gibt nur wieder, was das Team festgehalten hat.
- „Pausierte Routinen schalten auch die Vertretung aus.“ Nein. Die Vertretung hat einen eigenen Schalter unter „Mitglieder“.
