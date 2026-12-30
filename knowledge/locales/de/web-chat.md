---
id: web-chat
title: Web-Chat
summary: Chatten Sie mit Waka auf der Seite Chat: ein privater Hauptchat pro Team, gestreamte Antworten, anklickbare Freigaben, private Downloads und Verbindungskarten für WhatsApp, Telegram und Slack.
---

## Überblick

Die Seite Chat der Waka-Web-Konsole ist eine private Eins-zu-eins-Unterhaltung zwischen Ihnen und dem Waka Ihres Teams. Sie nutzt dieselben Skills, Dateien und Verbindungen wie WhatsApp, Telegram, iMessage und Slack. Antworten erscheinen laufend, während Waka sie schreibt, und die Ergebnisse von Automatisierungen, die Sie hier erstellt haben, erscheinen in derselben Unterhaltung.

## Verfügbarkeit und Voraussetzungen

- Links aus einem Auftragslauf, einer Aktivitätskarte oder einer E-Mail öffnen die separate private Unterhaltung des Auftrags, mit Titel und einem Weg zurück zum Chat. Andere Mitglieder, auch Admins, können sie nicht lesen. Die Konsole bietet noch keine Schaltfläche zum Starten eines Auftrags.
- Der Web-Chat braucht keine Einrichtung. Er funktioniert, sobald Sie angemeldet sind, außer Ihre Installation verlangt, dass Admins eines neuen Teams zuerst [zwei Einrichtungsschritte](getting-started.md) erledigen, und die Seite Chat ist die Seite, auf der sich die Konsole nach der Anmeldung öffnet. Ein neues Team zu erstellen kann [Early Access](early-access.md) erfordern.
- Jedes Team hat einen eigenen Hauptchat. Beim Teamwechsel öffnet sich der Hauptchat des jeweiligen Teams. Er zeigt die letzten 100 Nachrichten. Nach sieben Tagen ohne Nachricht verfällt der Verlauf.

## Verwendung

Schreiben Sie über der Symbolleiste. Wenn eine Rückfrage die aktuelle Genehmigungskarte zurückziehen würde, erscheint vor dem Senden ein Hinweis. Nutzen Sie die Schaltflächen der Karte zum Genehmigen oder Ablehnen.

Bei freigeschalteter Modellwahl wählen Sie im Nachrichtenfeld **Ausgewogen** oder **Smart** für Ihre nächste Nachricht. Oder geben Sie `!` ein, um die [Antwortbefehle](model-selection.md) mit ihren Modellen anzuzeigen. Klicken Sie auf einen Befehl oder wählen Sie ihn mit den Pfeiltasten und Enter oder Tab. Esc schließt das Menü. Erkannte Befehle erscheinen bei der Eingabe und in der gesendeten Nachricht hervorgehoben.

- Öffnen Sie Chat und tippen Sie Ihre Anfrage. In einer neuen, leeren Unterhaltung beginnt Waka mit einer kurzen Vorstellung in Ihrer Sprache: ein paar Dinge, die er mit den Skills und Verbindungen Ihres Teams tun kann, und welche Chat-Apps verfügbar sind. Diese erste Antwort zählt als normale Anfrage.
- Nach einer Antwort im Hauptchat oder im privaten Gespräch zu einer Aufgabe kann im leeren Nachrichtenfeld ein grauer Vorschlag für Ihre nächste Nachricht stehen (Tab oder der Pfeil am Handy übernimmt ihn; Esc oder Tippen blendet ihn aus). Schließt Waka eine Aufgabe ab, können unter der Antwort außerdem bis zu drei anklickbare Schaltflächen erscheinen – zum direkten Weitermachen oder um eine wiederkehrende Anfrage als Automatisierung zu speichern (mit Zeitplan und Ziel direkt auf der Schaltfläche; bei kostenpflichtigen Daten fragt Waka zuerst nach einer Ausgabenfreigabe). Die Schaltflächen bleiben sieben Tage lang und auch nach einem Neuladen erhalten und verschwinden bei einer neuen Nachricht. Zielgespräche haben keine Vorschläge oder Schaltflächen. Jede Erstellung verbraucht eine kleine Menge Credits; Admins können sie im Tab Einstellungen unter Mitglieder ausschalten.
- Bis Sie Ihre erste Nachricht senden, stehen über dem Nachrichtenfeld einige fertige Playbook-Karten. Klicken Sie auf eine, um ihre Anfrage ins Feld zu übernehmen, passen Sie sie bei Bedarf an und senden Sie sie. Alle Skills durchsuchen öffnet die Seite Skills.
- Tippen Sie / am Anfang des Nachrichtenfelds, um einen Skill nach Namen auszuwählen. Der Skill-Name wird in Ihrer Nachricht hervorgehoben. Auf der Seite Skills öffnet Im Chat ausprobieren den Chat mit der Beispielanfrage dieses Skills, die Sie nur noch senden müssen. In Slack nutzen kopiert die Anfrage für Ihre Direktnachricht mit Waka.
- Freigaben und Fragen erscheinen als Schaltflächen unter der Antwort von Waka. Klicken Sie auf eine, tippen Sie ihre Nummer oder Beschriftung, oder antworten Sie bei einer einzelnen Aktion in eigenen Worten (siehe [Freigaben](approvals.md)). Die Schaltflächen werden gesperrt, sobald Sie gewählt haben oder die Unterhaltung weitergegangen ist. Karten zu [Google-Kommentaren](google-comments.md) bleiben offen und brauchen einen Klick. Aufforderungen, sich bei einem verbundenen Dienst anzumelden oder WhatsApp, Telegram oder Slack zu verbinden (für Admins), erscheinen im Chat als Link oder Schaltflächenkarte.
- Warten mehrere E-Mails auf eine gemeinsame Freigabe, behält jede ihre Absätze unter Empfänger und Betreff. Entfernen Sie das Häkchen bei E-Mails, die Sie nicht senden möchten.
- Um Waka Bilder oder Dateien zu senden, klicken Sie auf die Büroklammer, ziehen Sie sie auf das Nachrichtenfeld oder fügen Sie einen Screenshot ein. Jede Datei wird sofort hochgeladen. Senden Sie, sobald sie bereit sind, mit oder ohne Text. Ihre Bilder und Videos erscheinen in Ihrer Nachricht, andere Dateien als Links, die nur Sie öffnen können.
- Während Waka arbeitet, fügt **Ergänzen** der Anfrage Details hinzu. **Einreihen** sendet nach der Antwort. Der Browser merkt sich Ihre Wahl. Command+Umschalt+Enter oder Strg+Umschalt+Enter wechselt den Modus einmalig.
- Sie können Nachrichten vorzeitig senden, entfernen oder bei leerem Eingabefeld bearbeiten. Die Warteschlange wartet auf Antworten und Freigaben. **Stopp** beendet die Arbeit und pausiert die Warteschlange. Beim Verlassen der Seite wird sie geleert.
- Ziehen Sie Dateien in den Chat. Wenn Platz ist, wird eingefügter Text ab 2.000 Zeichen oder 30 Zeilen zum Anhang. **Als Text einfügen** holt ihn zurück. Hochgeladene Dateien bleiben in Ihren privaten Dateien.
- Sie können die Seite schließen, während Waka arbeitet. Wenn Sie zurückkommen, auf jedem Gerät, oder nach einer abgebrochenen Verbindung zeigt sie „Arbeitet noch…“, bis die Antwort von selbst erscheint, bis zu 30 Minuten lang. Auch eine spätere Antwort erscheint noch. Wartet Waka auf Sie, sehen Sie stattdessen die Frage oder Freigabe. In der Zwischenzeit können Sie auf **Stopp** klicken oder eine weitere Nachricht senden. Eine Anfrage, die ohne Guthaben angehalten hat, [geht hier weiter](top-ups.md), sobald aufgeladen ist, wenn der Hinweis im Chat das sagt.
- Dateien, die Waka sendet, kommen als Download-Link an, den nur Sie öffnen können. Bilder (PNG, JPEG, GIF, WebP) und Videos (MP4, WebM, MOV) erscheinen auch in der Antwort: Klicken Sie auf ein Bild oder auf die Schaltfläche zum Vergrößern bei einem Video, um es größer anzuzeigen. Andere Dateien, auch SVG, zeigen vor dem Link ein Symbol für ihren Typ und erhalten am Ende der Antwort eine Karte mit Dateiname und Dateityp; ein Klick auf eines von beiden lädt sie herunter.
- Ein Link auf ein [Online-Doc](online-docs.md), den Waka sendet, zeigt vor dem Link das Doc-Symbol und erhält am Ende der Antwort eine Karte; ein Klick auf eines von beiden öffnet das Doc in einem neuen Tab.
- Jede Datei und jedes Doc erhält genau eine Karte, in der Reihenfolge der ersten Erwähnung in der Antwort, egal wie oft sie verlinkt sind. Die Karten erscheinen, sobald die Antwort fertig ist.
- E-Mail-Adressen in einer Antwort werden beim Anklicken kopiert, mit einem kurzen Hinweis „Kopiert“. Sie öffnen keine Mail-App.
- Unter jeder fertigen Antwort kopiert „Kopieren“ die ganze Antwort als Markdown. Antworten, die um eine Freigabe oder eine Anmeldung bitten, haben diese Schaltfläche nicht.
- Wenn Ihr Team Slack verbunden hat und Ihre bestätigte E-Mail-Adresse zu einem Slack-Vollmitglied passt, können Sie im Web-Chat Slack-Kanäle auflisten, denen sowohl Sie als auch Waka beigetreten sind (auch bei öffentlichen Kanälen), Verlauf oder Dateien lesen sowie dort im Kanal oder Thread posten und antworten (interne Kanäle direkt; externe Kanäle fragen vorab um Freigabe, außer automatisches Posten ist aktiv).
- Über dem Nachrichtenfeld kann ein Hinweis auf Chat-Apps zeigen, die Ihr Team anbietet und die Sie noch nicht verknüpft haben. Sie können ihn ausblenden.

## Grenzen

- Eine Nachricht kann bis zu 10 Dateien mit jeweils höchstens 100 MB enthalten. Sie können Sprachaufnahmen anhängen, aber Waka transkribiert sie im Web-Chat nicht. Wenn eine Sprachnachricht transkribiert werden soll, senden Sie sie über WhatsApp, die einzige Chat-App, in der Waka Sprachnachrichten transkribiert.
- Wenn ein Upload fehlschlägt, versuchen Sie es erneut oder entfernen Sie die Datei vor dem Senden. Entfernen Sie zu große Dateien. Wenn Sie mehr als 10 Dateien auswählen, prüfen Sie vor dem Fortfahren, welche übersprungen wurden. Waka kann lange Dateinamen kürzen. Erneute Versuche nutzen denselben Upload. Entfernen Sie eine unfertige Datei, wird temporärer Platz frei. Wurde die gespeicherte Kopie geändert, benennen Sie das Original vor dem erneuten Anhängen um.
- Scheitert der Versand, während Sie schon weiterschreiben, bleiben der bisherige Text und alle Anhänge zusammen über dem Eingabefeld. Senden oder leeren Sie den neuen Entwurf und wählen Sie „Entwurf wiederherstellen“. Beim Verlassen des Chats gehen ungesendete Entwürfe verloren.
- Dateien, die Waka sendet, sind auf jeweils 25 MB begrenzt.
- Stopp gilt für die gesendete Nachricht. Klicken Sie sehr früh, versucht Waka den Abbruch beim Start kurz erneut. Eine fast fertige Antwort kann trotzdem ankommen.
- Antworten stellen Markdown dar, auch Tabellen.

## Häufige Irrtümer

- „Mein Web-Chat und WhatsApp teilen sich einen Verlauf.“ Nein. Jede App führt ihre eigene Unterhaltung. Dateien und Gedächtnis gelten übergreifend.
- „Zwei Browser-Tabs ergeben zwei Unterhaltungen.“ Beide zeigen den Hauptchat Ihres Teams.
