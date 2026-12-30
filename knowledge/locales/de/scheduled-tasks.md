---
id: scheduled-tasks
title: Automatisierungen nach Zeitplan und Nachfassen
summary: Automatisierungen startet Waka von selbst. Erinnerungen oder regelmäßige Berichte planen, das Ziel der Ergebnisse wählen und Automatisierungen pausieren, fortsetzen oder abbrechen.
---

## Überblick

Eine Automatisierung ist Arbeit, die Waka von selbst startet, nach Zeitplan oder wenn etwas passiert. Dieser Artikel behandelt die nach Zeitplan. [Durch ein Ereignis gestartete](event-triggers.md) funktionieren anders. Nach Zeitplan führt Waka eine gespeicherte Anweisung aus, etwa eine Erinnerung oder einen Wochenbericht. Ergebnisse erscheinen standardmäßig im selben Chat, Slack-Thread oder Direktchat. Sagen Sie in Slack zum Beispiel „Poste den Wochenbericht jeden Montag um 9 Uhr in #vertrieb“. Ein neuer Beitrag in diesem oder einem anderen Kanal, dem Waka beigetreten ist, erfordert immer die Freigabe als Team-Automatisierung. Prüfen Sie vorher den Kanal.

Zeitpläne sind einmalig, wöchentlich (an gewählten Tagen oder jeden Tag), monatlich (Tag 1 bis 31; kürzere Monate nutzen ihren letzten Tag) oder alle N Minuten. Uhrzeiten richten sich nach Ihrer Zeitzone bei der Erstellung (Konto, sonst Team, sonst UTC).

In Direktchats sind persönliche Automatisierungen voreingestellt. Nur Sie sehen sie. Gemeinsame Chats in Slack und Teams verwenden standardmäßig Team-Automatisierungen. Alle Mitglieder sehen sie und sie nutzen nur Teamressourcen. Persönliche Automatisierungen können Ihre Konten und Ihre privaten Dateien nutzen. Team-Automatisierungen können in verifizierten internen Chats [Team-Docs aktualisieren](online-docs.md) und außerhalb von Teams auch Kollegen suchen.

Persönliche Automatisierungen können den Chat fortsetzen oder separat laufen. Team-Automatisierungen laufen immer separat. Ein separater Lauf beginnt mit der Anweisung, dem Aufgabengedächtnis und den letzten drei Ergebnissen. [Automatisierungsvorlagen](automation-templates.md) führen durch die Einrichtung im Chat. Mit „Eigene Automatisierung“ erstellte Automatisierungen sind persönlich und laufen separat. Die Ergebnisse gehen an den Web-Chat oder auf Wunsch an Ihr verknüpftes WhatsApp-, Telegram- oder iMessage-Konto.

Interne Slack-Automatisierungen können [Kanalnachrichten und Dateien zusammenfassen](channel-slack.md). Für einen anderen privaten oder geteilten Kanal erstellen Sie die Automatisierung in Ihrer Direktnachricht. Steht ein Bericht oder eine Antwort noch aus, kann Waka nachfassen und Ihnen den Zeitpunkt nennen.

Wakas eigene Prüfungen finden Sie unter [Systemroutinen](proactive-updates.md).

## Verfügbarkeit und Voraussetzungen

Die Konsole bietet noch keine Slack-Zielauswahl. Eingerichtete Slack-Automatisierungen können Teamergebnisse in einen internen Kanal oder persönliche Ergebnisse nur in den Direktchat ihres Erstellers senden. Ein erster Bericht kann sofort ankommen; eine unbestätigte Zustellung wird nicht automatisch wiederholt.

Verfügbar im angemeldeten Web-Chat, in verknüpften WhatsApp-, Telegram- und iMessage-Chats, in Slack, in [Microsoft Teams](channel-teams.md) und auf der Seite Automatisierungen der Web-App. Jeder Lauf zählt als normale Anfrage. In WhatsApp kann ein Ergebnis, das mehr als 24 Stunden nach Ihrer letzten Nachricht gesendet wird, warten, bis Sie wieder schreiben.

## Verwendung

- Schreib in einer privaten Nachricht „Erinnere mich in drei Tagen, falls niemand auf meine Rechnung in Gmail antwortet.“ Bei einer Antwort im selben Gmail-Verlauf beendet Waka die einmalige Erinnerung und gibt dir Bescheid. Automatische Antworten und Unzustellbarkeitsmeldungen zählen nicht. „Ich zahle nächste Woche“ ist kein Zahlungsnachweis. Falls sich die Benachrichtigung nicht einrichten lässt, prüft Waka zum vereinbarten Zeitpunkt. Wenn du nur die Uhrzeit änderst, bleiben die Benachrichtigungen aktiv. Änderst du die Anweisungen, prüft Waka erst zum vereinbarten Zeitpunkt, ob eine Antwort vorliegt.
- Erstellen: „Fasse jeden Werktag um 9 Uhr die gestern offenen Tickets zusammen.“ Waka speichert sie und nennt Inhalt, Termin und Ziel. Manche brauchen vorher Ihre Freigabe (siehe Grenzen).
- Beispiel: Bitten Sie Waka in der App, in der die Automatisierung läuft, um ein Beispielergebnis. Soll es privat bleiben, nutzen Sie einen Direktchat.
- Prüfen Sie beim Erstellen, Fortsetzen, Verschieben oder Ändern des Zeitplans in der Antwort oder auf der Karte den nächsten Termin, die Zeitzone und das Ziel. Beim Erstellen, Bearbeiten oder Kopieren in der Web-App stehen diese Angaben über der Schaltfläche zum Speichern. Ist der Termin einer wiederkehrenden Automatisierung bei der Freigabe schon vorbei, nennt Waka den nächsten. Bei „Jetzt ausführen“ zeigt die Karte das Ziel. Ohne Karte nennt Waka Zeit, Zeitzone und Ziel in der Antwort.
- Auflisten: „Welche Automatisierungen habe ich?“ Oder „Zeige alle Team-Automatisierungen“.
- Ändern, pausieren oder starten Sie die Automatisierung im Chat erneut. Bitten Sie Waka in Slack etwa „Sende meinen Wochenbericht künftig an #vertrieb“. Beim Verschieben bleiben Automatisierung und Verlauf erhalten. Das neue Ziel hat ein eigenes Aufgabengedächtnis. Waka muss dem Kanal angehören, bei privaten oder geteilten Kanälen auch Sie.
- Abbrechen: endgültig, nach Freigabe. Um vorerst zu stoppen, pausieren Sie. Verpasste Termine werden übersprungen.
- E-Mail: Wenn E-Mail auf der Installation eingerichtet ist, schickt Ihnen eine Automatisierung, die in den Web-Chat liefert, zusätzlich den Anfang jedes neuen Ergebnisses und einen Hinweis, wenn ein Lauf fehlschlägt. Siehe [E-Mails von Waka](email-notifications.md).
- Alle 7 Tage prüft Waka Ihre wiederkehrenden Automatisierungen und sendet nur bei Handlungsbedarf eine gebündelte private Zusammenfassung: bei wiederholten Kanal- oder Berechtigungsfehlern, hohem Credit-Verbrauch oder wenn niemand auf eine häufiger als wöchentlich laufende Automatisierung reagiert (ausgenommen WhatsApp sowie Teams-Gruppen und -Kanäle). KI-Tipps kosten bis zu 16 Team-Credits pro Zusammenfassung. Alternativ greifen kostenlose Regeln. In Slack-DMs können Sie die Automatisierung direkt auf wöchentlich umstellen, pausieren, 90 Tage beibehalten oder in der Konsole bearbeiten. Ungelesene Aufgaben laufen nach 7 Tagen ohne Antwort wöchentlich, bis wieder jemand reagiert. Aufgaben mit 5 aufeinanderfolgenden Kanal- oder Zugriffs-Fehlern (nie bei fehlenden Credits oder vorübergehenden Störungen) pausieren nach zwei unbeantworteten Zusammenfassungen über zwei Wochen automatisch. Verlässt der Ersteller das Team, enden persönliche Aufgaben ohne Mitteilung und Team-Aufgaben mit einem Hinweis an Admins zur Neuerstellung. Die Zusammenfassungen lassen sich in den Kontoeinstellungen oder im Privatchat ausschalten. Andere Kanäle enthalten Links zu den Aufgaben.
- Klicken Sie auf „Jetzt ausführen“ oder bitten Sie im Chat darum. Wenn Sie das innerhalb einer Minute wiederholen, zeigt Waka möglicherweise denselben Lauf und sein Ergebnis. Warten Sie eine Minute, bevor Sie es erneut versuchen. Der Tab „Läufe“ aktualisiert einen ausgewählten laufenden Vorgang bis zu zwei Minuten lang. Die Automatisierung muss noch aktiv sein und Sie müssen sie weiterhin verwalten dürfen.
- Falls Waka ein Ergebnis nicht zustellen konnte (in Slack [nennt eine DM den Grund](slack-notices.md)), beheben Sie das Problem und wählen Sie im Lauf „Erneut senden“. Sie können auch im Chat darum bitten. Nur das gespeicherte Ergebnis geht an das aktuelle Ziel der Automatisierung. Die Automatisierung läuft nicht erneut und es fallen keine weiteren Credits an. Bei unklarer Zustellung prüfen Sie den Chat. Waka sendet dann nicht erneut.
- Am Limit (meist 25 Minuten) kann nur die Person, die die Automatisierung erstellt hat, [den Lauf fortsetzen](approvals.md). Der Verlauf zeigt die Wartezeit an. Der nächste Lauf startet planmäßig.
- Schlägt die Zustellung in Telegram fehl, öffnen Sie im Verlauf die Chat-Apps. Verknüpfen Sie Ihr Konto bei Bedarf erneut. Fehlt der Bot, bitten Sie einen Admin um die Einrichtung.
- Stoppt ein Lauf oder bleibt etwas unerledigt, enthält die Nachricht einen Link zu diesem Lauf. Fehlt eine Freigabe, steht das ebenfalls dort.
- Unter „Läufe“ sehen Sie pro Lauf einen Status. Bei „Teilweise erledigt“ oder „Blockiert“ steht in der Nachricht, was Waka nicht prüfen konnte.
- „CSV exportieren“ umfasst die letzten 50 Läufe und zusätzlich den ausgewählten Lauf, falls er älter ist. Im Web-Chat zeigt der Verlauf die Namen zugestellter Dateien einschließlich exportierter PDFs. Bei Slack und privaten Chats in anderen Apps erscheinen nur Status und Grund. Nachrichten und Dateinamen bleiben verborgen.
- Eine Kopie einer zukünftigen einmaligen Automatisierung behält den ursprünglichen Zeitpunkt. Prüfen Sie bei der Zeitumstellung die angezeigte Zeitzone.

## Grenzen

- Persönliche Slack-Automatisierungen erfordern eine verifizierte Direktnachricht. Mitglieder können Team-Automatisierungen in verifizierten internen Kanälen, Gruppen-Direktnachrichten und aktivierten [Slack-Connect-Kanälen](channel-slack.md) planen. In Slack Connect erhält das Mitglied, das die Automatisierung erstellt hat, standardmäßig eine Vorschau per Direktnachricht. Sind externe Anfragen und automatische Beiträge aktiviert, können externe Teilnehmer nur in diesem Kanal Team-Automatisierungen in der Zeitzone des Workspaces planen und verwalten. Die Umstellung auf Vorschau blockiert diese Beiträge, bis ein Mitglied eine Automatisierung anlegt oder das automatische Posten wieder aufgenommen wird. Pausierte oder nicht verifizierte externe Ziele blockieren die Zustellung.
- Beim Erstellen aus dem Chat sind bis zu 30 aktive oder pausierte Automatisierungen nach Zeitplan pro Mitglied in einem Team möglich.
- Wiederholung alle N Minuten: mindestens 10 Minuten (30 Minuten bei manchen selbst gehosteten Installationen), höchstens 31 Tage.
- Titel bis zu 60 Zeichen, Anweisungen bis zu 2.000.
- Neue Automatisierungen mit Standardsichtbarkeit ohne eigenes Budget oder vorab freigegebene Schritte werden in diesem privaten oder internen Chat direkt gespeichert. Bei einmaligen Terminen in mehr als 7 Tagen oder neuen Beiträgen in internen Kanälen prüft Waka Ihre Anfrage. Bei Unklarheiten, wenn jemand hinzukommt oder Sie bereits 5 aktive einmalige Termine haben und einen weiteren hinzufügen, fragt Waka nach.
- Eindeutige interne Änderungen oder das Fortsetzen sind direkt möglich. Änderungen der Sichtbarkeit und das Aktivieren oder Erhöhen des AIsa-Budgets für kostenpflichtige Abfragen pro Lauf erfordern eine Freigabe. Für die Umstellung auf persönlich ist die vollständige Anweisung nötig. Siehe [Freigaben](approvals.md).
- Eine Automatisierung kann keine Automatisierungen erstellen. Nur automatisch erlaubte Werkzeuge und [von Ihnen freigegebene Schritte](automation-approvals.md) können laufen. Eine nach Zeitplan kann sich selbst abbrechen, wenn sie persönlich ist, oder als einmalige Automatisierung nach hinten verschieben (bis zu 3 Mal innerhalb von 7 Tagen nach der Erstellung, wenn die Automatisierung kein ausdrückliches positives AIsa-Datenbudget hat).
- In Chats mit Kontozugriff dürfen Tools mit **Auto** laufen. Tools mit **Fragen** laufen nur in vorab freigegebenen Schritten, Tools mit **Aus** nie.
- Nur die Person, die sie erstellt hat, verwaltet eine persönliche Automatisierung. Jedes Mitglied kann eine geplante Team-Automatisierung pausieren. Andere Änderungen brauchen die Person, die sie erstellt hat, oder einen Admin.
- Nur wer eine Automatisierung in WhatsApp, Telegram, iMessage, Slack oder Teams erstellt hat, kann sie jetzt ausführen oder ihre Anweisung ändern. Ausnahme: Bei Team-Automatisierungen in Kanälen und Gruppen in Slack oder Teams können auch Admins die Anweisung ändern, wenn sie den Kanal oder die Gruppe öffnen können. In der Web-App lässt sie sich nicht verschieben. In Slack können Sie eigene Slack-Team-Automatisierungen auf neue Beiträge in diesem oder einem anderen Kanal mit Waka umstellen. Für Direktnachrichten oder eine andere App erstellen Sie dort eine neue Automatisierung und brechen die alte gesondert ab.
- Automatisierungen in Teams senden Dateien und Ergebnisse an den ursprünglichen Chat oder an [ein von Ihnen genanntes Ziel](teams-other-rooms.md). Erstellen Sie persönliche Automatisierungen im privaten Chat. Interne Gruppen und Kanäle erlauben nur Team-Automatisierungen, die verbundene Teamkonten nutzen können. Der Verlauf zeigt keine gesendeten Inhalte. Mitglieder können nach einem Ergebnis sieben Tage lang im Gruppenchat oder Thread nachfragen. Erwähnen Sie Waka, wenn der Kanal dies erfordert.

## Häufige Irrtümer

- Ein Lauf, der nichts zu berichten hat, sendet möglicherweise keine Nachricht. Schweigen ist kein Fehler.
- Ein Lauf, der etwas nicht prüfen konnte (eine Quelle ist ausgefallen, ein Konto ist abgelaufen), sagt, welche Prüfungen er nicht durchführen konnte. Er meldet das nie als „nichts geändert“.
- Waka denkt nicht von selbst daran, „später nachzusehen“, es sei denn, er hat ein Nachfassen geplant.
- Im Webchat, in WhatsApp und in Telegram können Sie im selben Chat zu den letzten drei Ergebnissen Ihrer separat ausgeführten persönlichen Aufgaben aus den vergangenen 24 Stunden nachfragen.
- Wenn Sie Ihre Zeitzone ändern, werden bestehende Automatisierungen nicht verschoben.
