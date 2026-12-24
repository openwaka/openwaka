---
id: event-triggers
title: Ereignisaktionen für Apps, Webhooks, Slack und Teams
summary: Öffentliche Seiten und Feeds beobachten, auf E-Mails, Tabellenzeilen, Bestellungen oder Nachrichten in Slack und Teams reagieren und Ereignisaktionen verwalten.
source: d236a81a9c3a
---

## Überblick

Schreiben Sie „Beobachte diese Preisseite und melde Preisänderungen“ oder senden Sie einen RSS- oder Atom-Feed für neue Beiträge. Der öffentliche Link muss ohne Anmeldung und JavaScript lesbar sein. Das Team sieht die Überwachung. Bestätigen Sie Adresse, Intervall und Ziel einmal. Danach sagt Waka Ihnen, falls der gewünschte Teil im gelesenen Text fehlt. Standard ist eine Stunde, möglich sind 10 Minuten (manchmal 30) bis 7 Tage.

Eine unveränderte Seite verbraucht kein Guthaben, auch wenn „vor 5 Minuten“ weiterläuft. Jede andere Änderung prüft ein Agent. Das kostet Guthaben. Er meldet nichts, wenn es nicht das ist, wonach Sie gefragt haben. Nach 10 solchen Prüfungen in Folge erhalten Sie einmal privat Bescheid. Lassen Sie seltener prüfen oder beenden Sie die Überwachung, wenn sie zu viel kostet. Auch nach drei Lesefehlern in Folge erhalten Sie einmal privat Bescheid. Beide Hinweise kommen im Web-Chat, per verknüpfter Slack-DM und im privaten Chat an, den Sie für Ergebnisse gewählt haben. Die Prüfungen laufen weiter. Schlägt ein Lauf fehl, meldet die nächste Prüfung die Änderung erneut. Nur wenn Sie selbst pausiert haben, gilt beim Fortsetzen die aktuelle Version als Ausgangspunkt.

Waka kann auf App-Updates, Webhooks und Nachrichten in Slack- und Teams-Kanälen reagieren. Die Quelle legt fest, wo Waka nachsieht. Die Aktion bestimmt, was passiert. Zum Beispiel „Fasse jeden gewonnenen Auftrag in #sales zusammen.“

Für jede Aktion gibt es zwei Arten:

- **Agent**: Waka liest jedes Ereignis und entscheidet, was zu sagen ist. Das passt, wenn eine Einschätzung nötig ist, etwa bei verärgerten Kunden. Jedes Ereignis verbraucht Guthaben wie eine normale Anfrage.
- **Skript**: Ein kleines Python-Programm prüft jedes Ereignis. Nur der ausgegebene Text wird gesendet. Das passt bei häufigen Ereignissen mit festen Regeln, etwa Bestellungen über 500 US-Dollar. Waka kann das Skript für Sie schreiben. Dabei läuft kein KI-Modell, deshalb wird kein Guthaben verbraucht.

## Verfügbarkeit und Voraussetzungen

Verbinden Sie Ihr Konto unter **Integrationen**. Bei Apps wie Gmail oder Notion schlägt die Seite danach Aufträge vor, die Sie im Webchat öffnen können. Oder bitten Sie Waka im Chat: „Fasse jede neue Kundenmail in meinem Gmail-Konto für mich zusammen.“ Auch neue Zeilen in Google Sheets oder Änderungen in Linear oder GitHub sind möglich. Die Auswahl hängt von der App und Ihren Rechten ab. Prüfen Sie Konto, Ereignis, Filter und Auftrag vor der Freigabe. Einer vorhandenen Quelle können Sie weitere Aktionen hinzufügen.

Gmail sendet Betreff und Nachrichten-ID ohne den Text der E-Mail. Wählen Sie **Agent**, damit Waka die E-Mail bei entsprechender Berechtigung über dieses Konto liest. Skripte können nur die gesendeten Felder verwenden.

Für private oder nur mit Einzelnen geteilte Konten nutzen Sie den Privatchat. Nur Sie sehen und verwalten diese Aktionen. Bei Teamkonten sehen alle die Aktionen, verwalten dürfen sie die erstellende Person und Admins.

Nutzen Sie einen internen Chat, in dem Sie angemeldet oder mit Ihrem Konto verknüpft sind. Reine Teams-Mitglieder können diese Funktion nicht nutzen. Richten Sie Aktionen für Slack und Teams im privaten Chat ein. Verbinden Sie Slack und laden Sie Waka in den Kanal ein. Verbinden Sie für Teams zuerst Teams, fügen Sie Waka dem Team hinzu und nutzen Sie in Waka und Teams dieselbe E-Mail-Adresse oder verbinden Sie Ihr Microsoft-Konto im Profil, sofern verfügbar. Nur Sie können diese Aktionen sehen und verwalten. Das gilt auch gegenüber Admins. Gemeinsame Webhook-Aktionen sieht das ganze Team, einschließlich der Skripte und der letzten Fehler. Ersteller und Admins können sie verwalten. Nur der Ersteller sieht die letzte Skriptausgabe in der Liste.

Standardmäßig gehen Ergebnisse an den Chat, in dem Sie die Aktion einrichten. In der Konsole ist unter **Ergebnisse senden an** der **Web-Chat** vorausgewählt. Wählen Sie Ihre Slack-DM, WhatsApp, Telegram, iMessage oder einen Slack-Kanal, dem Sie und Waka angehören. Verknüpfen Sie fehlende Apps unter **Chat-Apps**. Bitten Sie Waka um eine Änderung oder öffnen Sie die Aktion und wählen Sie **Ziel ändern**.

Alle im Kanal können die Ergebnisse lesen, auch private Nachrichten oder Angaben aus dem Quellkonto. Solange Sie Zugriff haben, kann der Agent darüber Informationen lesen. Ihre anderen privaten Konten, Dateien, Notizen und Erinnerungen bleiben privat. Für externe Kanäle bestätigen Sie zuerst eine private Vorschau, außer wenn automatisches Posten aktiv ist. Eine Pause im Workspace blockiert die Veröffentlichung.

Scheitert die Zugriffsprüfung, stoppt die Zustellung. Waka benachrichtigt Sie einmal im Web-Chat und per verknüpfter Slack-DM. Nach Ablauf des 24-Stunden-Fensters bei WhatsApp antworten Sie auf eine Benachrichtigung, um alle wartenden Ergebnisse der Reihe nach mit Titel zu erhalten. Sie verfallen nach sieben Tagen.

## Verwendung

1. Bitten Sie Waka etwa „Melde neue Bestellungen mit mehr als einer Woche Lieferzeit“ oder „Achte in #vertrieb auf Angebotsanfragen“. Für ein Skript sagen Sie zum Beispiel „Schreib ein Skript, das mir Bestellungen über 500 US-Dollar meldet und den Rest ignoriert“. Prüfen Sie die Quelle und die Anweisung vor der Freigabe. Die Freigabe zeigt das ganze Skript. Ist es für Ihre Chat-App zu lang, bittet Waka Sie, im Webchat weiterzumachen.
2. Öffnen Sie bei einem Webhook den Einrichtungslink im privaten Webchat. Melden Sie sich an und wählen Sie **Zugangsdaten anzeigen**. Kopieren Sie die Angaben in die sendende App. Kann sie Updates nicht signieren, bitten Sie beim Einrichten um eine Adresse mit gemeinsamem Token. Halten Sie die gesamte Adresse geheim.
3. Testen Sie die Aktion mit einer Beispielbestellung. Die Vorschau zeigt den Antwortentwurf oder das Ergebnis des Skripts, ohne etwas zu senden, auf das Internet zuzugreifen oder in anderen Apps etwas zu ändern. Ein echter Test erfordert Ihre Freigabe.
4. Wählen Sie unter **Geplante Aufgaben** den Bereich **Ereignisaktionen**. **Neue Aktion** erstellt dort eine Webhook-Aktion, auf Wunsch mit Ihrem eigenen Skript. Öffnen Sie eine Zeile, um das Skript zu lesen, den letzten Lauf zu prüfen oder die Aktion zu pausieren, fortzusetzen oder zu löschen. **Neuer Einrichtungslink** ersetzt den alten Link. Jeder Link gilt einmal innerhalb von 30 Minuten.
5. Öffnen Sie bei **Skript** vor dem Speichern **Skript testen**. Passen Sie das Beispielereignis im JSON-Format an und wählen Sie **Vorschau ausführen**. Nach höchstens 30 Sekunden sehen Sie die Ausgabe, einen Hinweis zum Überspringen oder einen Python-Fehler. Die Vorschau läuft offline, sendet nichts, speichert keinen Lauf und verbraucht kein Guthaben.
6. Schlägt ein Skript fehl, fragen Sie Waka „Warum kommt meine Bestellmeldung nicht mehr? Behebe den Fehler und teste mit einer Beispielbestellung“. Geben Sie das korrigierte Skript frei und setzen Sie die Aktion dann fort.

## Grenzen

Manche Apps prüfen alle paar Minuten auf neue Einträge nach der ersten Prüfung. Jede Zustellung kann extra kosten, auch bei Skripten. Für Tagesberichte ist eine geplante Aufgabe günstiger. Fragen Sie Waka nach Unterbrechungen oder prüfen Sie das letzte Ereignis und Fehler in der Liste. Sobald der Zugriff zurückkehrt, laufen neue Ereignisse wieder. Prüfen Sie nach der erneuten Anmeldung, welches Konto Sie gewählt haben. Setzen Sie jede pausierte Ereignisaktion einzeln fort. Wurde die Verbindung entfernt, erstellen Sie eine neue Ereignisaktion. Pausieren Sie alle Aktionen, pausiert das Abo. Löschen Sie die letzte, endet es.

Wählen Sie in Slack einen oder alle geeigneten Kanäle mit Lesezugriff. In Teams gilt eine Aktion für einen Standardkanal samt Antworten. Bearbeitete oder gelöschte Nachrichten, Gruppenchats und Besprechungen lösen nichts aus. Beim Trennen von Teams werden diese Aktionen gelöscht. Lassen Sie eine Aktion nicht über ein verbundenes Konto in denselben Kanal schreiben. Dieser Beitrag löst sie erneut aus. Waka überspringt Bots, Direktnachrichten, unternehmensübergreifende Kanäle, Kanäle mit Gästen und solche, die sich nicht verifizieren lassen. Jede Quelle akzeptiert bis zu 240 Updates pro Minute. Pro Team dürfen bis zu 240 Läufe warten oder laufen, darunter höchstens 10 Skriptläufe gleichzeitig und 30 Skriptstarts pro Minute.

Ein Skript darf pro Ereignis bis zu 10 Minuten laufen, bei beobachteten Seiten 30 Sekunden. Manche Installationen beenden es früher. Es läuft für sich in einer abgeschotteten Umgebung, ohne Ihre Dateien, verbundenen Konten oder Erinnerungen. Echte Läufe können auf das Internet zugreifen, Vorschauen laufen ohne Internetzugang. Schreiben Sie keine Passwörter in ein Skript. Ein Skript darf bis zu 16.000 Zeichen lang sein und pro Ereignis bis zu 8.000 Zeichen senden. Gibt es nichts aus, wird nichts gesendet.

Nach drei Fehlern in Folge pausiert Waka die eigenständige Aktion. Überschreitet ein Skript die Zeit, zählt das als Fehler; ein vorübergehender Systemausfall pausiert eine funktionierende Aktion hingegen nicht. Beheben Sie den Fehler vor dem Fortsetzen.

## Häufige Irrtümer

Beim Löschen entfällt auch der Verlauf dieser Aktion. Andere Aktionen derselben Quelle laufen weiter. Mit einem neuen Link lassen sich dieselben Zugangsdaten erneut anzeigen. Die in Ihrer App gespeicherten Daten bleiben gültig.

Ein Skript hält sich genau an seine Regeln. Es kann keinen Tonfall einschätzen und keine Tools von Waka nutzen. Wählen Sie dafür **Agent**. Um die Art zu wechseln, erstellen Sie eine neue Aktion und löschen die alte. Adresse und Intervall einer Überwachung bleiben fest. Bitten Sie Waka für andere Werte, sie neu anzulegen, und löschen Sie die alte.
