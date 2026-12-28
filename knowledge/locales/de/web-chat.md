---
id: web-chat
title: Web-Chat
summary: Chatten Sie mit Waka auf der Seite Chat: ein privater Hauptchat pro Team, gestreamte Antworten, anklickbare Freigaben, private Downloads und Verbindungskarten für WhatsApp, Telegram und Slack.
---

## Überblick

Chat ist Ihre private Unterhaltung mit Waka im Team, mit denselben Skills, Dateien und Verbindungen wie in den Chat-Apps. Antworten erscheinen laufend; Ergebnisse hier erstellter Automatisierungen kommen hier an.

## Verfügbarkeit und Voraussetzungen

- Links aus einem Auftragslauf, einer Aktivitätskarte oder einer E-Mail öffnen die separate private Unterhaltung des Auftrags, mit Titel und einem Weg zurück zum Chat. Andere Mitglieder, auch Admins, können sie nicht lesen. Die Konsole bietet noch keine Schaltfläche zum Starten eines Auftrags.
- Teammitglieder öffnen nach Anmeldung Chat, gegebenenfalls nach der [Einrichtung](getting-started.md). Neue Teams können eine [Early-Access-Zusage](early-access.md) benötigen.
- Jedes Team hat einen eigenen Hauptchat. Beim Teamwechsel öffnet sich der Hauptchat des jeweiligen Teams. Er zeigt die letzten 100 Nachrichten. Nach sieben Tagen ohne Nachricht verfällt der Verlauf.

## Verwendung

Bei freier Modellwahl wählen Sie **Ausgewogen** oder **Smart** für die nächste Nachricht. `!` zeigt [Antwortbefehle](model-selection.md): klicken oder mit Pfeilen und Enter/Tab wählen, Esc schließt. Erkannte Befehle bleiben hervorgehoben.

- Neue Chats beginnen mit einer Vorstellung verfügbarer Skills, Verbindungen und Apps in Ihrer Sprache. Sie zählt als normale Anfrage.
- Graue Vorschläge im Hauptchat und im privaten Gespräch zu einer Aufgabe, nicht bei Zielen: mit Tab oder dem Handypfeil übernehmen, bearbeiten und senden. Esc oder Tippen blendet sie aus. Sie kosten etwas Guthaben; Admins schalten sie unter Mitglieder → Einstellungen ab.
- Vor der ersten Nachricht füllen Playbook-Karten einen bearbeitbaren Entwurf aus. **Alle Skills durchsuchen** öffnet Skills.
- `/` am Anfang wählt einen hervorgehobenen Skill. **Im Chat ausprobieren** füllt dessen Beispiel vor; **In Slack nutzen** kopiert es für Ihre DM.
- [Freigaben](approvals.md) per Schaltfläche, Nummer oder Beschriftung beantworten, einzelne Aktionen auch frei. Nach Antwort oder Fortgang sperrt die Karte. [Google-Kommentare](google-comments.md) bleiben offen und brauchen einen Klick. Anmeldung und App-Verknüpfung erscheinen als Link/Karte; Slack-Verknüpfung nur für Admins.
- Warten mehrere E-Mails auf eine gemeinsame Freigabe, behält jede ihre Absätze unter Empfänger und Betreff. Entfernen Sie das Häkchen bei E-Mails, die Sie nicht senden möchten.
- Um Waka Bilder oder Dateien zu senden, klicken Sie auf die Büroklammer, ziehen Sie sie auf das Nachrichtenfeld oder fügen Sie einen Screenshot ein. Jede Datei wird sofort hochgeladen. Senden Sie, sobald sie bereit sind, mit oder ohne Text. Ihre Bilder und Videos erscheinen in Ihrer Nachricht, andere Dateien als Links, die nur Sie öffnen können.
- Während Waka arbeitet, fügt **Ergänzen** der Anfrage Details hinzu. **Einreihen** sendet nach der Antwort. Der Browser merkt sich Ihre Wahl. Command+Umschalt+Enter oder Strg+Umschalt+Enter wechselt den Modus einmalig.
- Sie können Nachrichten vorzeitig senden, entfernen oder bei leerem Eingabefeld bearbeiten. Die Warteschlange wartet auf Antworten und Freigaben. **Stopp** beendet die Arbeit und pausiert die Warteschlange. Beim Verlassen der Seite wird sie geleert.
- Ziehen Sie Dateien in den Chat. Wenn Platz ist, wird eingefügter Text ab 2.000 Zeichen oder 30 Zeilen zum Anhang. **Als Text einfügen** holt ihn zurück. Hochgeladene Dateien bleiben in Ihren privaten Dateien.
- Nach Rückkehr oder Verbindungsabbruch zeigt die Seite bis 30 Minuten „Arbeitet noch…“, sonst die offene Frage/Freigabe. Auch spätere Antworten erscheinen. Stoppen oder weiterschreiben bleibt möglich. Bei angekündigter [Fortsetzung nach Aufladung](top-ups.md) geht die Anfrage hier weiter.
- Downloads sind privat. PNG/JPEG/GIF/WebP und MP4/WebM/MOV lassen sich vergrößern. Andere Dateien samt SVG haben ein Symbol und eine Downloadkarte. [Online-Docs](online-docs.md) öffnen per Symbol oder Karte einen neuen Tab.
- Nach Antwortende erscheint je Datei/Doc eine Karte in Reihenfolge der ersten Erwähnung, auch bei mehrfachen Links.
- E-Mail-Adressen in einer Antwort werden beim Anklicken kopiert, mit einem kurzen Hinweis „Kopiert“. Sie öffnen keine Mail-App.
- Unter jeder fertigen Antwort kopiert „Kopieren“ die ganze Antwort als Markdown. Antworten, die um eine Freigabe oder eine Anmeldung bitten, haben diese Schaltfläche nicht.
- Über dem Nachrichtenfeld kann ein Hinweis auf Chat-Apps zeigen, die Ihr Team anbietet und die Sie noch nicht verknüpft haben. Sie können ihn ausblenden.

## Grenzen

- Maximal 10 Dateien zu je 100 MB pro Nachricht. Audiotranskription gibt es nur in WhatsApp.
- Fehlgeschlagene Uploads wiederholen oder entfernen; zu große entfernen. Bei mehr als 10 Auswahl prüfen. Namen können gekürzt werden. Wiederholen nutzt denselben Upload, Entfernen unfertiger Dateien gibt Platz frei. Wurde die gespeicherte Kopie geändert, Original vor erneutem Anhängen umbenennen.
- Scheitert der Versand, während Sie schon weiterschreiben, bleiben der bisherige Text und alle Anhänge zusammen über dem Eingabefeld. Senden oder leeren Sie den neuen Entwurf und wählen Sie „Entwurf wiederherstellen“. Beim Verlassen des Chats gehen ungesendete Entwürfe verloren.
- Dateien, die Waka sendet, sind auf jeweils 25 MB begrenzt.
- Stopp gilt für die gesendete Nachricht. Klicken Sie sehr früh, versucht Waka den Abbruch beim Start kurz erneut. Eine fast fertige Antwort kann trotzdem ankommen.
- Antworten stellen Markdown dar, auch Tabellen.

## Häufige Irrtümer

- „Mein Web-Chat und WhatsApp teilen sich einen Verlauf.“ Nein. Jede App führt ihre eigene Unterhaltung. Dateien und Gedächtnis gelten übergreifend.
- „Zwei Browser-Tabs ergeben zwei Unterhaltungen.“ Beide zeigen den Hauptchat Ihres Teams.
