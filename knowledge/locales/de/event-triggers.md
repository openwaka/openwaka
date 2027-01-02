---
id: event-triggers
title: Automatisierungen für Apps, Webhooks, Slack und Teams
summary: Lassen Sie Setall auf Gmail-Nachrichten, neue Tabellenzeilen, Bestellungen, Slack-Beiträge oder Teams-Nachrichten reagieren. Prüfen und verwalten Sie jede Automatisierung.
---

## Überblick

Eine [Automatisierung](scheduled-tasks.md) kann starten, wenn etwas passiert: bei einem App-Update, einem Webhook, einer [geänderten Webseite](watch-pages.md) oder einer Nachricht in einem Slack- oder Teams-Kanal. Die Quelle legt fest, wo Setall nachsieht. Ihre Anweisung bestimmt, was passiert. Zum Beispiel „Fasse jeden gewonnenen Auftrag in #sales zusammen.“

Es gibt zwei Arten:

- **Agent**: Setall liest jedes Ereignis und entscheidet, was zu sagen ist. Das passt, wenn eine Einschätzung nötig ist, etwa bei verärgerten Kunden. Läufe und Vorschauen verbrauchen Guthaben wie normale Anfragen.
- **Skript**: Ein kleines Python-Programm prüft jedes Ereignis. Nur der ausgegebene Text wird gesendet. Das passt bei häufigen Ereignissen mit festen Regeln, etwa Bestellungen über 500 US-Dollar. Setall kann das Skript für Sie schreiben. Dabei läuft kein KI-Modell, deshalb wird kein Guthaben verbraucht.

Für alle Absender einer Webhook-Automatisierung nutzt der Agent dasselbe [Aufgaben-Gedächtnis](memory.md) je Ziel. Hinterlegen Sie Regeln in den Anweisungen. Das Gedächtnis dient nur für Feldformate und Einheiten, nicht für Kundendaten.

## Verfügbarkeit und Voraussetzungen

Verbinden Sie Ihr Konto unter **Integrationen**. Bei Apps wie Gmail oder Notion schlägt die Seite danach Aufträge vor, die Sie im Webchat öffnen können. Oder bitten Sie Setall im Chat: „Fasse jede neue Kundenmail in meinem Gmail-Konto für mich zusammen.“ Auch neue Zeilen in Google Sheets oder Änderungen in Linear oder GitHub sind möglich. Die Auswahl hängt von der App und Ihren Rechten ab. Prüfen Sie Konto, Ereignis, Filter und Auftrag vor der Freigabe. Einer vorhandenen Quelle können Sie weitere Automatisierungen hinzufügen.

Gmail sendet Betreff und Nachrichten-ID ohne den Text der E-Mail. Wählen Sie **Agent**, damit Setall die E-Mail bei entsprechender Berechtigung über dieses Konto liest. Skripte können nur die gesendeten Felder verwenden.

Für private oder nur mit Einzelnen geteilte Konten nutzen Sie den Privatchat. Nur Sie sehen und verwalten diese Automatisierungen. Bei Teamkonten sehen sie alle, verwalten dürfen sie die erstellende Person und Admins.

Nutzen Sie einen internen Chat, in dem Sie angemeldet oder mit Ihrem Konto verknüpft sind. Richten Sie Automatisierungen für Slack- und Teams-Nachrichten im privaten Chat ein. Verbinden Sie Slack und laden Sie Setall in den Kanal ein. Verbinden Sie für Teams zuerst Teams, fügen Sie Setall dem Team hinzu und nutzen Sie in Setall und Teams dieselbe E-Mail-Adresse oder verbinden Sie Ihr Microsoft-Konto im Profil, sofern verfügbar. Nur Sie können diese Automatisierungen sehen und verwalten. Das gilt auch gegenüber Admins. Gemeinsame Webhook-Automatisierungen sieht das ganze Team, einschließlich der Skripte und der letzten Fehler. Ersteller und Admins können sie verwalten. Nur der Ersteller sieht die letzte Skriptausgabe.

Standardmäßig gehen Ergebnisse an den Chat, in dem Sie die Automatisierung einrichten. Beim Erstellen eines Webhooks können Sie einen vorhandenen privaten Teams-Chat oder einen internen Standardkanal wählen. Jedes Ergebnis beginnt einen neuen Beitrag. Für einen Gruppenchat oder eine Antwort fragen Sie Setall direkt dort. In der Konsole ist unter **Ergebnisse senden an** der **Web-Chat** vorausgewählt. Wählen Sie Ihre Slack-DM, WhatsApp, Telegram, iMessage oder einen Slack-Kanal, dem Sie und Setall angehören. Verknüpfen Sie fehlende Apps unter **Chat-Apps**. Wer die Automatisierung erstellt hat, kann Setall um eine Änderung bitten oder in ihrem Menü **Ziel ändern** wählen. Reine Teams-Mitglieder erhalten keine Slack-DMs. Ist „Mit Microsoft Teams fortfahren“ nicht aktiviert, erhalten sie Ergebnisse nur in Teams, und Einrichtungslinks für Webhooks öffnet für sie ein Admin.

Alle im Kanal oder Gruppenchat können die Ergebnisse lesen, auch private Nachrichten oder Angaben aus dem Quellkonto. Solange Sie Zugriff haben, kann der Agent darüber Informationen lesen. Ihre anderen privaten Konten, Dateien, Notizen und Erinnerungen bleiben privat. In Kanälen und Gruppenchats in Teams erscheinen nur Ergebnisse von Team-Automatisierungen, und keine, solange Externe dabei sind. Für externe Slack-Kanäle bestätigen Sie zuerst eine private Vorschau, außer wenn automatisches Posten aktiv ist. Eine Pause im Workspace blockiert die Veröffentlichung.

Für einen externen Slack-Kanal brauchen Sie ein Teamkonto, das für externe Kanäle freigegeben ist. Ergebnisse aus persönlichen Konten und privaten Kanalabos bleiben im Team. Setall prüft die Freigabe vor dem Senden erneut, auch bei automatischer Veröffentlichung.

Scheitert die Zugriffsprüfung, stoppt die Zustellung. Setall benachrichtigt Sie einmal im Web-Chat und per verknüpfter Slack-DM, bei Ergebnissen für Teams auch in Ihrem privaten Teams-Chat. Nach Ablauf des 24-Stunden-Fensters bei WhatsApp antworten Sie auf eine Benachrichtigung, um alle wartenden Ergebnisse der Reihe nach mit Titel zu erhalten. Sie verfallen nach sieben Tagen.

## Verwendung

1. Bitten Sie Setall etwa „Melde neue Bestellungen mit mehr als einer Woche Lieferzeit“ oder „Achte in #vertrieb auf Angebotsanfragen“. Für ein Skript sagen Sie zum Beispiel „Schreib ein Skript, das mir Bestellungen über 500 US-Dollar meldet und den Rest ignoriert“. Prüfen Sie die Quelle und die Anweisung vor der Freigabe. Die Freigabe zeigt das ganze Skript. Ist es für Ihre Chat-App zu lang, bittet Setall Sie, im Webchat weiterzumachen.
2. Öffnen Sie bei einem Webhook den Einrichtungslink in Ihrem privaten Chat mit Setall. Melden Sie sich an und wählen Sie **Zugangsdaten anzeigen**. Kopieren Sie die Angaben in die sendende App. Kann sie Updates nicht signieren, bitten Sie beim Einrichten um eine Adresse mit gemeinsamem Token. Halten Sie die gesamte Adresse geheim.
3. Testen Sie die Automatisierung mit einer Beispielbestellung. Die Vorschau zeigt den Antwortentwurf oder das Ergebnis des Skripts, ohne etwas zu senden, auf das Internet zuzugreifen oder in anderen Apps etwas zu ändern. Vorschauen für Agenten verbrauchen Guthaben, Vorschauen für Skripte nicht. Ein echter Test erfordert Ihre Freigabe.
4. Wählen Sie unter **Automatisierungen** **Neue Automatisierung** und dann **Webhook**, um eine für einen Webhook zu erstellen, auf Wunsch mit Ihrem eigenen Skript. Öffnen Sie eine Zeile, um das Skript zu lesen und den letzten Lauf zu prüfen. Im Menü der Zeile können Sie die Automatisierung pausieren, fortsetzen oder löschen. **Neuer Einrichtungslink** ersetzt den alten Link. Jeder Link gilt einmal innerhalb von 30 Minuten.
5. Öffnen Sie bei **Skript** vor dem Speichern **Skript testen**. Passen Sie das Beispielereignis im JSON-Format an und wählen Sie **Vorschau ausführen**. Nach höchstens 30 Sekunden sehen Sie die Ausgabe, einen Hinweis zum Überspringen oder einen Python-Fehler. Die Vorschau läuft offline, sendet nichts, speichert keinen Lauf und verbraucht kein Guthaben.
6. Schlägt ein Skript fehl, fragen Sie Setall „Warum kommt meine Bestellmeldung nicht mehr? Behebe den Fehler und teste mit einer Beispielbestellung“. Geben Sie das korrigierte Skript frei und setzen Sie die Automatisierung dann fort.

Wählen Sie das Ziel für Ergebnisse. Ihr Team sieht die Automatisierung und ihre Anweisungen. Geben Sie für Integrationen App, Aktion und Empfänger an. Nur Teamkonten sind verfügbar. Aktionen mit Genehmigung werden übersprungen.

Bitten Sie Setall in einem privaten Ziel direkt um einen Webhook. Zeigen Sie eine Beispielmeldung ohne Zugangsdaten. Prüfen Sie für eine bestimmte Lieferung Bestellnummer und Ereignis auf der Karte. Das Ziel erhält die passenden Feldwerte und einige IDs. Für die vollständige Nachricht brauchen Sie eine Automatisierung.

Öffnen Sie nach dem Speichern den Einrichtungslink und zeigen Sie die Zugangsdaten vertraulich an. Sie können das Python-3-Beispiel ohne oder mit Schlüssel kopieren. Halten Sie den Schlüssel geheim. Ein Test löst die Automatisierung aus und kann Credits verbrauchen. Prüfen Sie Eingang und Ergebnis in der Automatisierung. Verwenden Sie je Ereignis eine neue ID, außer bei Wiederholungen desselben Ereignisses. Ziele ignorieren Wiederholungen mit derselben ID für 24 Stunden. Ohne ID werden nur identische Nachrichten innerhalb von 10 Minuten übersprungen. Schon eine andere Sendezeit zählt als neues Ereignis.

Wenn **Ziele** auch Automatisierungen enthält, pausiert das Abschließen im Chat die Überwachung. Sie können sie später fortsetzen.

## Grenzen

Manche Apps prüfen alle paar Minuten auf neue Einträge nach der ersten Prüfung. Jede Zustellung kann extra kosten, auch bei Skripten. Für Tagesberichte ist ein Zeitplan günstiger. Fragen Sie Setall nach Unterbrechungen oder öffnen Sie die Zeile, um das letzte Ereignis und Fehler zu prüfen. Sobald der Zugriff zurückkehrt, laufen neue Ereignisse wieder. Prüfen Sie nach der erneuten Anmeldung, welches Konto Sie gewählt haben. Setzen Sie jede pausierte Automatisierung einzeln fort. Wurde die Verbindung entfernt, erstellen Sie eine neue Automatisierung. Pausieren Sie alle Automatisierungen, pausiert das Abo. Löschen Sie die letzte, endet es.

Wählen Sie in Slack einen oder alle geeigneten Kanäle mit Lesezugriff. In Teams gilt eine Automatisierung für einen Standardkanal samt Antworten. Bearbeitete oder gelöschte Nachrichten, Gruppenchats und Besprechungen lösen nichts aus. Beim Trennen von Teams werden diese Automatisierungen gelöscht. Lassen Sie eine Automatisierung nicht über ein verbundenes Konto in denselben Kanal schreiben. Dieser Beitrag löst sie erneut aus. Setall überspringt Bots, Direktnachrichten, unternehmensübergreifende Kanäle, Kanäle mit Gästen und solche, die sich nicht verifizieren lassen. Jede Quelle akzeptiert bis zu 240 Updates pro Minute. Pro Team dürfen bis zu 240 Läufe warten oder laufen, darunter höchstens 10 Skriptläufe gleichzeitig und 30 Skriptstarts pro Minute.

Ein Skript darf pro Ereignis bis zu 10 Minuten laufen. Manche Installationen beenden es früher. Es läuft für sich in einer abgeschotteten Umgebung, ohne Ihre Dateien, verbundenen Konten oder Erinnerungen. Echte Läufe können auf das Internet zugreifen, Vorschauen laufen ohne Internetzugang. Schreiben Sie keine Passwörter in ein Skript. Ein Skript darf bis zu 16.000 Zeichen lang sein und pro Ereignis bis zu 8.000 Zeichen senden. Gibt es nichts aus, wird nichts gesendet. Gibt die isolierte Umgebung insgesamt mehr als 64 KiB an Text und Fehlermeldungen zurück, endet der Lauf ohne Nachricht.

Nach drei Fehlern in Folge pausiert Setall die Automatisierung und informiert privat die Person, die sie erstellt hat. Überschreitet ein Skript die Zeit, zählt das als Fehler; ein vorübergehender Systemausfall pausiert eine funktionierende hingegen nicht. Beheben Sie den Fehler vor dem Fortsetzen. Erneutes Pausieren setzt den Fehlerzähler zurück. Die Fehlermeldung bleibt erhalten. Während der Pause ändern verspätete Ergebnisse den Zähler nicht.

## Häufige Irrtümer

Beim Löschen entfällt auch der Verlauf dieser Automatisierung. Andere derselben Quelle laufen weiter. Mit einem neuen Link lassen sich dieselben Zugangsdaten erneut anzeigen. Die in Ihrer App gespeicherten Daten bleiben gültig.

Ein Skript hält sich genau an seine Regeln. Es kann keinen Tonfall einschätzen und keine Tools von Setall nutzen. Wählen Sie dafür **Agent**. Um die Art zu wechseln, erstellen Sie eine neue Automatisierung und löschen die alte.
