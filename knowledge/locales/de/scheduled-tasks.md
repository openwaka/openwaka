---
id: scheduled-tasks
title: Geplante Aufgaben und Nachfassen
summary: Erinnerungen oder regelmäßige Berichte planen. Ergebnisse erscheinen standardmäßig im selben Chat. In Slack können Sie einen Kanal für neue Beiträge wählen.
source: 36cecd348b54
---

## Überblick

Waka kann später eine gespeicherte Anweisung ausführen, etwa eine Erinnerung oder einen Wochenbericht. Ergebnisse erscheinen standardmäßig im selben Chat, Slack-Thread oder Direktchat. Sagen Sie in Slack zum Beispiel „Poste den Wochenbericht jeden Montag um 9 Uhr in #vertrieb“. Ein neuer Beitrag in diesem oder einem anderen Kanal, dem Waka beigetreten ist, erfordert immer die Freigabe als Teamaufgabe. Prüfen Sie vorher den Kanal.

Zeitpläne sind einmalig, wöchentlich (an gewählten Tagen oder jeden Tag), monatlich (Tag 1 bis 31; kürzere Monate nutzen ihren letzten Tag) oder alle N Minuten. Uhrzeiten richten sich nach Ihrer Zeitzone bei der Erstellung (Konto, sonst Team, sonst UTC).

In Direktchats sind persönliche Aufgaben voreingestellt. Nur Sie sehen sie. Gemeinsame Chats in Slack und Teams verwenden standardmäßig Teamaufgaben. Alle Mitglieder sehen sie und sie nutzen nur Teamressourcen. Persönliche Aufgaben können Ihre Konten und Ihre privaten Dateien nutzen. Teamaufgaben können in verifizierten internen Chats [Team-Docs aktualisieren](online-docs.md) und außerhalb von Teams auch Kollegen suchen.

Persönliche Aufgaben können den Chat fortsetzen oder separat laufen. Team-Aufgaben laufen immer separat. Ein separater Lauf beginnt mit der Anweisung, dem Aufgabengedächtnis und den letzten drei Ergebnissen. [Automatisierungsvorlagen](automation-templates.md) führen durch die Einrichtung im Chat. Mit „Eigene Aufgabe“ erstellte Aufgaben sind persönlich und laufen separat. Die Ergebnisse gehen an den Web-Chat oder auf Wunsch an Ihr verknüpftes WhatsApp-, Telegram- oder iMessage-Konto.

Interne Slack-Aufgaben können [Kanalnachrichten und Dateien zusammenfassen](channel-slack.md). Für einen anderen privaten oder geteilten Kanal erstellen Sie die Aufgabe in Ihrer Direktnachricht. Steht ein Bericht oder eine Antwort noch aus, kann Waka nachfassen und Ihnen den Zeitpunkt nennen.

Für Webhooks und Slack-Nachrichten siehe [Ereignisaktionen](event-triggers.md). Wakas eigene Prüfungen finden Sie unter [Systemroutinen](proactive-updates.md).

## Verfügbarkeit und Voraussetzungen

Verfügbar im angemeldeten Web-Chat, in verknüpften WhatsApp-, Telegram- und iMessage-Chats, in Slack, im [Microsoft-Teams-Pilotprojekt](channel-teams.md) und auf der Seite Geplante Aufgaben der Web-App. Jeder Lauf zählt als normale Anfrage. In WhatsApp kann ein Ergebnis, das mehr als 24 Stunden nach Ihrer letzten Nachricht gesendet wird, warten, bis Sie wieder schreiben.

## Verwendung

- Erstellen: „Fasse jeden Werktag um 9 Uhr die gestern offenen Tickets zusammen.“ Waka zeigt die Details und speichert, nachdem Sie freigegeben haben.
- Beispiel: Bitten Sie Waka in der App, in der die Aufgabe läuft, um ein Beispielergebnis. Soll es privat bleiben, nutzen Sie einen Direktchat.
- Prüfen Sie beim Erstellen, Fortsetzen, Verschieben oder Ändern des Zeitplans auf der Karte den nächsten Termin, die Zeitzone und das Ziel. Beim Erstellen, Bearbeiten oder Kopieren in der Web-App stehen diese Angaben über der Schaltfläche zum Speichern. Ist der Termin einer wiederkehrenden Aufgabe bei der Freigabe schon vorbei, nennt Waka den nächsten. Bei „Jetzt ausführen“ zeigt die Karte das Ziel. Bei Rückfragen ohne Karte kann Waka Zeit und privaten Chat direkt bestätigen.
- Auflisten: „Welche Aufgaben habe ich?“ Oder „Zeige alle Team-Aufgaben“. Gemeinsame Chats zeigen die Anweisungen nicht.
- Ändern, pausieren oder starten Sie die Aufgabe im Chat erneut. Bitten Sie Waka in Slack etwa „Sende meinen Wochenbericht künftig an #vertrieb“. Nach der Freigabe bleiben Aufgabe und Verlauf erhalten. Das neue Ziel hat ein eigenes Aufgabengedächtnis. Waka muss dem Kanal angehören, bei privaten oder geteilten Kanälen auch Sie.
- Abbrechen: endgültig, nach Freigabe. Um vorerst zu stoppen, pausieren Sie. Verpasste Termine werden übersprungen.
- E-Mail: Wenn E-Mail auf der Installation eingerichtet ist, schickt Ihnen eine Aufgabe, die in den Web-Chat liefert, zusätzlich den Anfang jedes neuen Ergebnisses und einen Hinweis, wenn ein Lauf fehlschlägt. Siehe [E-Mails von Waka](email-notifications.md).
- Klicken Sie auf „Jetzt ausführen“ oder bitten Sie im Chat darum und bestätigen Sie. Wenn Sie das innerhalb einer Minute wiederholen, zeigt Waka möglicherweise denselben Lauf und sein Ergebnis. Warten Sie eine Minute, bevor Sie es erneut versuchen. Der Tab „Läufe“ aktualisiert einen ausgewählten laufenden Vorgang bis zu zwei Minuten lang. Die Aufgabe muss noch aktiv sein und Sie müssen sie weiterhin verwalten dürfen.
- Falls Waka ein Ergebnis nicht zustellen konnte, beheben Sie das Problem und wählen Sie im Lauf „Erneut senden“. Sie können auch im Chat darum bitten und bestätigen. Nur das gespeicherte Ergebnis geht an das aktuelle Ziel der Aufgabe. Die Aufgabe läuft nicht erneut und es fallen keine weiteren Credits an. Bei unklarer Zustellung prüfen Sie den Chat. Waka sendet dann nicht erneut.
- Am Limit (meist 25 Minuten) kann nur die Person, die die Aufgabe erstellt hat, [den Lauf fortsetzen](approvals.md). Der Verlauf zeigt die Wartezeit an. Der nächste Lauf startet planmäßig.
- Schlägt die Zustellung in Telegram fehl, öffnen Sie im Verlauf die Chat-Apps. Verknüpfen Sie Ihr Konto bei Bedarf erneut. Fehlt der Bot, bitten Sie einen Admin um die Einrichtung.
- Stoppt ein Lauf oder bleibt etwas unerledigt, enthält die Nachricht einen Link zu diesem Lauf. Fehlt eine Freigabe, steht das ebenfalls dort.
- Unter „Läufe“ sehen Sie pro Lauf einen Status. Bei „Teilweise erledigt“ oder „Aufgabe blockiert“ steht in der Nachricht, was Waka nicht prüfen konnte.
- „CSV exportieren“ umfasst die letzten 50 Läufe und zusätzlich den ausgewählten Lauf, falls er älter ist. Im Web-Chat zeigt der Verlauf die Namen zugestellter Dateien einschließlich exportierter PDFs. Bei Slack und privaten Chats in anderen Apps erscheinen nur Status und Grund. Nachrichten und Dateinamen bleiben verborgen.
- Beim Ändern anderer Felder bleibt das Budget exakt erhalten. Sie können bis zu sechs Nachkommastellen in USD angeben. Eine Kopie einer zukünftigen einmaligen Aufgabe behält den ursprünglichen Zeitpunkt. Prüfen Sie bei der Zeitumstellung die angezeigte Zeitzone.

## Grenzen

- Persönliche Slack-Aufgaben erfordern eine verifizierte Direktnachricht. Mitglieder können Team-Aufgaben in verifizierten internen Kanälen, Gruppen-Direktnachrichten und aktivierten [Slack-Connect-Kanälen](channel-slack.md) planen. In Slack Connect erhält das Mitglied, das die Aufgabe erstellt hat, standardmäßig eine Vorschau per Direktnachricht. Sind externe Anfragen und automatische Beiträge aktiviert, können externe Teilnehmer nur in diesem Kanal Team-Aufgaben in der Zeitzone des Workspaces planen und verwalten. Die Umstellung auf Vorschau blockiert diese Beiträge, bis ein Mitglied eine Aufgabe anlegt oder das automatische Posten wieder aufgenommen wird. Pausierte oder nicht verifizierte externe Ziele blockieren die Zustellung.
- Beim Erstellen aus dem Chat sind bis zu 30 aktive oder pausierte Aufgaben pro Mitglied in einem Team möglich.
- Wiederholung alle N Minuten: mindestens 10 Minuten (30 Minuten bei manchen selbst gehosteten Installationen), höchstens 31 Tage.
- Titel bis zu 60 Zeichen, Anweisungen bis zu 2.000.
- Ein Nachfassen wird nur dann ohne Freigabe gespeichert, wenn es persönlich und einmalig ist, für diesen Chat gilt, innerhalb von 7 Tagen fällig ist, kein eigenes AIsa-Datenbudget hat und Sie weniger als 5 aktive einmalige persönliche Aufgaben haben.
- Eine Aufgabe kann ein vorab freigegebenes AIsa-Datenbudget pro Lauf haben, das mit Ihrer Freigabe im Chat oder auf der Seite Geplante Aufgaben festgelegt wird. Kostenpflichtige AIsa-Abfragen innerhalb dieses Budgets laufen bei jedem geplanten Lauf automatisch. Das Erhöhen oder Aktivieren des Budgets, das Ändern der Anweisung, des Zeitplans oder der Sichtbarkeit einer Aufgabe oder das Fortsetzen im Chat erfordert Ihre Freigabe. Wird eine Team-Aufgabe wieder auf persönlich gestellt, müssen Sie außerdem die vollständige Anweisung angeben, damit Sie prüfen können, was in Ihrem Namen läuft.
- Eine geplante Aufgabe kann keine Aufgaben erstellen und keine Aktionen freigeben. Nur automatisch erlaubte Werkzeuge können laufen. Sie kann seine eigene persönliche Aufgabe abbrechen oder eine einmalige Aufgabe nach hinten verschieben (bis zu 3 Mal innerhalb von 7 Tagen nach der Erstellung, wenn die Aufgabe kein ausdrückliches positives AIsa-Datenbudget hat).
- In Chats mit Kontozugriff dürfen Tools mit **Auto** laufen. **Fragen** und **Aus** verhindern die Ausführung.
- Nur die Person, die sie erstellt hat, verwaltet eine persönliche Aufgabe. Jedes Mitglied kann eine Team-Aufgabe pausieren. Andere Änderungen brauchen die Person, die sie erstellt hat, oder einen Admin.
- Nur wer eine Aufgabe in WhatsApp, Telegram, iMessage oder Slack erstellt hat, kann ihre Anweisung ändern. Diese Aufgaben lassen sich nicht manuell starten und in der Web-App nicht verschieben. In Slack können Sie eigene Slack-Teamaufgaben auf neue Beiträge in diesem oder einem anderen Kanal mit Waka umstellen. Externe dürfen das nur im bisherigen Kanal. Für Direktnachrichten oder eine andere App erstellen Sie dort eine neue Aufgabe und brechen die alte gesondert ab.
- Geplante Teams-Aufgaben senden Dateien und Ergebnisse an den ursprünglichen Chat oder an [ein von Ihnen genanntes Ziel](teams-other-rooms.md). Erstellen Sie persönliche Aufgaben im privaten Chat. Interne Gruppen und Kanäle erlauben nur Teamaufgaben, die verbundene Teamkonten nutzen können. Nur wer die Aufgabe erstellt hat, kann die Anweisung ändern. Diese Aufgaben lassen sich nicht manuell starten. Der Verlauf zeigt keine gesendeten Inhalte. Mitglieder können nach einem Ergebnis sieben Tage lang im Gruppenchat oder Thread nachfragen. Erwähnen Sie Waka, wenn der Kanal dies erfordert.

## Häufige Irrtümer

- Ein Lauf, der nichts zu berichten hat, sendet möglicherweise keine Nachricht. Schweigen ist kein Fehler.
- Ein Lauf, der etwas nicht prüfen konnte (eine Quelle ist ausgefallen, ein Konto ist abgelaufen), sagt, welche Prüfungen er nicht durchführen konnte. Er meldet das nie als „nichts geändert“.
- Waka denkt nicht von selbst daran, „später nachzusehen“, es sei denn, er hat ein Nachfassen geplant.
- Eine Antwort auf ein getrennt ausgeführtes Ergebnis setzt Ihren normalen Chat fort, der diesen Lauf nicht gesehen hat.
- Wenn Sie Ihre Zeitzone ändern, werden bestehende Aufgaben nicht verschoben.
