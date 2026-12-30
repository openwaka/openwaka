---
id: link-whatsapp
title: WhatsApp verknüpfen
summary: Verknüpfen Sie Ihr WhatsApp-Konto unter Chat-Apps, um privat mit Waka zu chatten, Fotos, Dokumente und Sprachnachrichten zu senden und Dateien zurückzuerhalten.
---

## Überblick

Mit der WhatsApp-Verknüpfung haben Sie über die WhatsApp-Business-Nummer von Waka einen privaten Eins-zu-eins-Chat mit dem Waka Ihres Teams. Er nutzt dieselben Skills, Dateien und Verbindungen wie der Web-Chat. Sie können Fotos, Dokumente und Sprachnachrichten senden, und Waka kann Dateien zurücksenden.

## Verfügbarkeit und Voraussetzungen

- Verwendet Ihr Waka-Konto eine E-Mail-Adresse, bestätigen Sie sie vor dem Verknüpfen.

- WhatsApp ist verfügbar, sobald es für Ihre Installation eingerichtet ist. Andernfalls führt Chat-Apps es als nicht eingerichtet auf.
- In manchen Installationen können Admins eines neuen Teams die App erst verknüpfen, nachdem sie Waka zu Slack oder Microsoft Teams hinzugefügt und ein Tool verbunden haben. Siehe [Erste Schritte](getting-started.md).
- KI-Antworten in WhatsApp sind nach Region begrenzt. Standardmäßig erhalten nur Nummern aus der EU, Island, Liechtenstein, Norwegen, Brasilien und der Türkei Antworten. Andere Nummern können sich verknüpfen, erhalten aber den Hinweis „Für diese Nummer nicht verfügbar“. Der Admin der Installation kann diese Prüfung abschalten oder ein Team ausnehmen, damit seine verknüpften Mitglieder aus jeder Region chatten können. Chat-Apps listet die Regionen auf, solange die Prüfung aktiv ist.
- Manchmal stellt WhatsApp die Antworten von Waka zeitweise in ein ganzes Land nicht zu, auch wenn Sie zuerst schreiben. Betrifft das Ihre Nummer, steht es im WhatsApp-Fenster unter Chat-Apps. Nutzen Sie bis dahin Telegram, Slack oder den Web-Chat.

## Verwendung

- Verknüpfen: Bitten Sie Waka im Web-Chat oder in einem privaten Chat in Slack oder Telegram, WhatsApp zu verbinden (Waka sendet eine private Schaltfläche im Chat, die das WhatsApp-Verknüpfungsfenster unter Chat-Apps öffnet und bestätigt, sobald die Verknüpfung abgeschlossen ist), oder melden Sie sich in der Web-Konsole an, öffnen Sie Chat-Apps und wählen Sie neben WhatsApp „Verbinden“. Senden Sie dann den vorausgefüllten Code an die Business-Nummer (oder scannen Sie den QR-Code). Der Code funktioniert einmal und läuft nach 10 Minuten ab. Mitglieder, die nur Slack ohne verknüpftes Web-Konto nutzen, müssen sich zuerst mit Slack in der Web-Konsole anmelden, womit sie dem Team beitreten, oder dem Team mit der bestätigten E-Mail-Adresse ihres Slack-Profils beitreten. Auf Anfrage schickt Waka ihnen den Link.
- Waka behält vor der Verknüpfung nur Ihre letzte private Nachricht für eine Stunde. Nach der Verknüpfung nennt Waka das Team und antwortet sofort. Senden Sie Nachrichten mit Dateien oder mehr als 4.000 Zeichen danach erneut. Liegt keine Nachricht vor, begrüßt Sie Waka mit Beispielen und verbundenen Tools.
- Nach der Verknüpfung zeigt Chat-Apps Chat öffnen, was die Unterhaltung mit der Business-Nummer öffnet.
- Nachrichten laufen in dem Team des Mitglieds, das den Verknüpfungscode angefordert hat.
- Dateien, die Sie senden: Fotos, Dokumente und Sprachnachrichten. Waka kann eine Kopie in Ihren privaten Dateien ablegen und transkribiert Sprachnachrichten (das verbraucht Teamguthaben). Gelingt das nicht, bittet er Sie zu tippen.
- Dateien, die Waka sendet, kommen als Anhänge an.
- Nutzen Sie die Freigabetaste oder tippen Sie die Nummer oder Beschriftung ein. Bei einer einzelnen Aktion können Sie auch frei antworten.
- Passen die Empfänger oder andere Angaben einer Freigabe für eine verbundene App nicht auf eine Karte, sendet Waka zuerst alles in bis zu sechs nummerierten Nachrichten. Danach folgt eine kurze Karte. Prüfen Sie die Nachrichten und antworten Sie dann auf die Karte. Eine Antwort vor der Karte zählt nicht. Lässt sich eine Nachricht nicht senden, bricht Waka die Anfrage ab und gibt Ihnen einen Link zum Web-Chat. Längere Listen gehen ebenfalls in den Web-Chat.
- Ist nur der Nachrichtentext zu lang, zeigt die Karte den Anfang davon, und Waka sendet vorher nichts. Lassen Sie sich vor der Freigabe den vollständigen Text von Waka zeigen.
- Trennen: Wählen Sie unter Chat-Apps neben WhatsApp „Verwalten“, dann „Trennen“, und bestätigen Sie. Waka löscht den Verlauf dieses Chats. Auch das Verlassen des Teams trennt die Verbindung.

Im Einzelchat können Sie Waka auch bitten, Ihr eigenes Konto zu trennen. Nach der Bestätigung antwortet Waka dort für dieses Team nicht mehr.

## Grenzen

- Nur private Chats. Waka nimmt nicht an WhatsApp-Gruppen teil.
- Ein WhatsApp-Konto gehört immer nur einem Mitglied. Um es einem anderen Mitglied zu übergeben, prüfen Sie in WhatsApp beide Teamnamen und die anfragende E-Mail-Adresse. Antworten Sie innerhalb von fünf Minuten mit `CONFIRM MOVE` oder mit `CANCEL MOVE`, um abzubrechen. Der bisherige Unterhaltungsverlauf wird nicht mitgenommen. Auch das Trennen löscht diesen Verlauf.
- Dateien, die Waka sendet, sind auf jeweils 25 MB begrenzt, und eingehende Dateien über 25 MB werden nicht abgerufen. Zusätzlich gelten die eigenen Grenzen von WhatsApp.
- WhatsApp erlaubt freie Nachrichten nur innerhalb von 24 Stunden nach Ihrer letzten Nachricht. Ein geplantes Ergebnis, das dieses Zeitfenster verpasst, wird zurückgehalten. Ist eine genehmigte Hinweisvorlage eingerichtet, erhalten Sie einen Hinweis, und das Ergebnis kommt an, nachdem Sie geantwortet haben.
- Waka sendet die Antwort, sobald sie fertig ist. Wenn Sie während der Bearbeitung Details ergänzen, kann Waka sie in der laufenden Antwort berücksichtigen.
- Antworten vermeiden Tabellen und nutzen kurze Absätze oder nummerierte Zeilen.
- Ändert Ihr Admin die Business-Nummer, schreiben Sie an die neue Nummer oder verknüpfen Sie erneut. Die Einrichtung und die Mitgliederseite zeigen nur Verknüpfungen mit der aktuellen Business-Nummer an.

## Häufige Irrtümer

- „Wenn ich WhatsApp verknüpfe, bekomme ich ein neues Team.“ Nein. Nachrichten laufen in dem Team des Mitglieds, das den Verknüpfungscode angefordert hat.
- „Mein Web-Chat und WhatsApp teilen sich einen Verlauf.“ Nein. Jede App führt ihre eigene Unterhaltung. Dateien und Gedächtnis gelten übergreifend.
