---
id: proactive-updates
title: Proaktive Updates und Abwesenheitsvertretung
summary: Wann Waka in Slack von sich aus schreibt und wie Sie das beenden, wie Admins die Systemroutinen einschalten oder pausieren und wie Waka Sachfragen für abwesende Teammitglieder beantwortet.
source: 5c8bad7688d5
---

## Überblick

Diese drei Funktionen sind unabhängig von [Antworten ohne @Erwähnung](channel-slack.md). Die Vertretung hat Vorrang.

- **Heartbeat** sucht nach blockierter Arbeit: eine geplante Team-Automatisierung, die immer wieder fehlschlägt, eine Frage, die niemand beantwortet hat, oder ein Doc, das laut neueren Nachrichten veraltet ist. Waka sagt, was feststeckt, und bietet einen nächsten Schritt an.
- **Wiederkehrende Arbeit erkennen** (Workflow Discovery) sucht nach Arbeit, die jemand immer wieder von Hand erledigt, etwa einen Bericht an jedem Freitag. Waka teilt dieser Person mit, was aufgefallen ist, und bietet an, das zu übernehmen.
- **Abwesenheitsvertretung** beantwortet eine Sachfrage im Thread, wenn das erwähnte Teammitglied abwesend ist. Sie ist aus, bis ein Admin sie einschaltet.

Die meisten Prüfungen enden ohne Nachricht. Waka schreibt nur, wenn es etwas Konkretes gibt.

## Verfügbarkeit und Voraussetzungen

Alle drei brauchen einen [verbundenen Slack-Workspace](channel-slack.md) und verbrauchen Teamguthaben, auch wenn eine Prüfung ohne Nachricht endet. Ist das Guthaben aufgebraucht, pausieren sie, bis wieder Guthaben da ist.

Heartbeat und „Wiederkehrende Arbeit erkennen“ heißen zusammen Systemroutinen. Sie sind aus, bis ein Admin sie einzeln einschaltet. Die Verbindung mit Slack startet sie nicht. Alle im Team können sie sehen. Nur Admins können sie einschalten, pausieren, fortsetzen oder die Vertretung einschalten.

Waka liest geplante Team-Automatisierungen, Team-Docs und die öffentlichen Kanäle, denen Waka beigetreten ist. Für die Vertretung kann Waka auch den privaten Kanal lesen, in dem die Frage gestellt wurde.

## Verwendung

1. Routinen ansehen: Öffnen Sie „Automatisierungen“ und wählen Sie „Systemroutinen“. Jede Zeile zeigt die nächste Prüfung oder warum die Routine nicht läuft.
2. Admins können eine Routine in der jeweiligen Zeile einschalten, pausieren oder fortsetzen. Die Pause stoppt weitere Nachrichten auch bei einer laufenden Prüfung. Nur ein Admin kann eine manuelle Pause aufheben.
3. Ein Angebot annehmen: Antworten Sie im selben Thread oder in der Direktnachricht, zum Beispiel „Ja, bitte einrichten.“ Waka fragt nach, was noch offen ist, etwa Uhrzeit oder Kanal, und zeigt Ihnen die Automatisierung zur Freigabe. Vorher wird nichts eingerichtet. Siehe [Automatisierungen](scheduled-tasks.md).
4. Vertretung einschalten (Admins): Öffnen Sie unter „Einstellungen → Mitglieder“ den Tab „Einstellungen“ und aktivieren Sie „Abwesende Teammitglieder vertreten“. Admins können beide Einstellungen auch [im Chat](change-settings-in-chat.md) ändern.
5. Sich vertreten lassen: Setzen Sie einen Slack-Status, der Ihre Abwesenheit zeigt, etwa „Urlaub“, „Out of office“ oder 🌴. Erwähnt Sie jemand in einem Kanal, kann Waka im Thread antworten. Die Antwort nennt Ihren Namen, verlinkt die Quelle und weist darauf hin, dass Waka nichts für Sie freigeben oder entscheiden kann.
6. Zurückkommen: Entfernen Sie den Status. Nach Ihrer nächsten Nachricht in einem Kanal, in dem Waka ist, erhalten Sie eine Direktnachricht mit Links zu bis zu fünf Threads, die Waka in den letzten 30 Tagen beantwortet hat.

Wann geprüft wird, in der Zeitzone des Teams:

- Heartbeat prüft montags bis freitags gegen 9:00 und 15:00 Uhr. Hat seit der letzten Prüfung niemand geschrieben, fällt die nächste aus.
- „Wiederkehrende Arbeit erkennen“ läuft zum ersten Mal innerhalb von etwa zwei Werktagen nach dem Einschalten. Nach jedem Angebot wartet Waka länger: 5, 10, dann 20 Werktage.
- Bei beiden Routinen entfällt die Prüfung, wenn sie mehr als eine Stunde zu spät kommt.

Wenn es im Team ruhig wird:

- In einem Slack-Workspace mit ein oder zwei Personen pausieren beide Routinen nach drei ruhigen Tagen, jedoch nicht in den ersten vier Tagen. Ein Admin kann sie fortsetzen.
- Im kostenlosen Tarif enden die Prüfungen nach 21 Tagen ohne Nachrichten und beginnen wieder, sobald jemand schreibt. Nach 84 Tagen pausieren die Routinen und laufen mit der nächsten Nachricht von selbst weiter.

Wenn Waka sich vorstellt:

- Ein Admin kann Waka in Slack an Teammitglieder schreiben lassen. Haben Sie so eine Nachricht erhalten, wählen Sie **Loslegen**, geben Sie Ihren Arbeitsbereich an und [verbinden Sie ein Tool](connect-your-tools.md). Einige Minuten später schickt Waka Ihnen ein erstes Update aus Ihren Tools.
- Wählen Sie darunter **Montag bis Freitag um 8:30 Uhr senden**, damit es weiter kommt. Zum Ändern oder Beenden antworten Sie dort.
- Möchten Sie keine Nachrichten mehr, wählen Sie auf der Seite hinter **Loslegen** die Option **Keine Nachrichten mehr von Waka**. Haben Sie Ihren Bereich schon gewählt, wählen Sie zuerst **Ändern**. Damit enden Einladungen, Erinnerungen und Direktnachrichten der Systemroutinen, und Ihr Update pausiert. Waka antwortet weiter, wenn Sie schreiben. **Rückgängig** hebt das wieder auf.

## Grenzen

- Eine Prüfung sendet höchstens eine Kanalnachricht und fünf Direktnachrichten. Jede Direktnachricht betrifft nur die eigene Arbeit der Person.
- Systemroutinen lesen nie private Kanäle, Direktnachrichten, mit anderen Unternehmen geteilte Kanäle, persönliche Automatisierungen, private Dateien oder das persönliche Gedächtnis.
- Bei einer Prüfung oder Vertretung erstellt Waka keine Automatisierungen, bearbeitet keine Docs und ändert nichts in anderen Apps. Endet die Arbeit mit etwas Sensiblem, etwa E-Mails an Kunden oder Zahlungen, bietet Waka einen Entwurf an, den eine Person prüft.
- Die Vertretung nennt nur Fakten aus Team-Docs oder Kanalnachrichten. Bei Freigaben, Entscheidungen, Meinungen, Zusagen und vertraulichen Themen oder ohne Quelle schweigt Waka.
- Waka antwortet pro Thread einmal und nur, wenn die Nachricht genau ein abwesendes Teammitglied und sonst niemanden erwähnt. In Direktnachrichten, Gruppennachrichten und Kanälen mit Gästen oder anderen Unternehmen gibt es keine Vertretung. Hat die abwesende Person schon geantwortet, hält Waka sich heraus.
- Wird eine Prüfung unterbrochen, wiederholt Waka sie nicht. Es geht mit der nächsten weiter.

## Häufige Irrtümer

- „Waka ist still, also ist etwas kaputt.“ Stille ist das normale Ergebnis. Unter „Systemroutinen“ sehen Sie die nächste Prüfung.
- „Systemroutinen sind meine Automatisierungen.“ Nein. Uhrzeit und Anweisungen lassen sich nicht ändern. Für einen festen Bericht erstellen Sie eine [Automatisierung](scheduled-tasks.md).
- „Waka kann etwas freigeben, während eine Führungskraft fehlt.“ Nein. Waka gibt nur wieder, was das Team festgehalten hat.
- „Pausierte Routinen schalten auch die Vertretung aus.“ Nein. Die Vertretung hat einen eigenen Schalter unter „Mitglieder“.
