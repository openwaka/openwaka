---
id: link-telegram
title: Telegram verknüpfen
summary: Verknüpfen Sie Ihr Telegram-Konto unter Chat-Apps, um privat mit Setall zu chatten, Fotos und Dokumente zu senden, Freigaben per Schaltfläche zu beantworten und Dateien zurückzuerhalten.
---

## Überblick

Mit der Telegram-Verknüpfung haben Sie über den Telegram-Bot von Setall einen privaten Eins-zu-eins-Chat mit dem Setall Ihres Teams. Er nutzt dieselben Skills, Dateien und Verbindungen wie der Web-Chat. Sie können Fotos und Dokumente senden, und Setall kann Dateien zurücksenden.

## Verfügbarkeit und Voraussetzungen

- Wenn Sie eine E-Mail-Adresse verwenden, bestätigen Sie sie, bevor Sie im Chat oder in der Konsole einen neuen Telegram-Link erhalten. Melden Sie sich mit einem E-Mail-Code an. Ist nur die Passwortanmeldung möglich, bitten Sie den Betreiber, E-Mail-Codes zu aktivieren.

- Telegram ist verfügbar, sobald es für Ihre Installation eingerichtet ist (auf openwaka.com ist es das). Andernfalls führt Chat-Apps es als nicht eingerichtet auf.
- In manchen Installationen können Admins eines neuen Teams die App erst verknüpfen, nachdem sie Setall zu Slack oder Microsoft Teams hinzugefügt und ein Tool verbunden haben. Siehe [Erste Schritte](getting-started.md).

## Verwendung

- Verknüpfen: Bitten Sie Setall im Web-Chat oder in einem privaten Chat in Slack oder WhatsApp, Telegram zu verbinden (Setall sendet im Chat eine private Verbinden-Schaltfläche und bestätigt, sobald Sie in Telegram auf Start tippen), oder öffnen Sie Chat-Apps und wählen Sie neben Telegram „Verbinden“. Wählen Sie dann Telegram öffnen, scannen Sie den QR-Code mit Ihrem Telefon oder kopieren Sie den Link auf das Gerät, auf dem Sie Telegram nutzen, und tippen Sie auf Starten (Start). Der Link funktioniert einmal und läuft nach 10 Minuten ab. Funktioniert er nicht mehr, antwortet der Bot mit einem Link, über den Sie einen neuen bekommen. Nur-Slack-Mitglieder ohne verknüpftes Web-Konto müssen sich zuerst in der Web-Konsole mit Slack anmelden, womit sie dem Team beitreten, oder dem Team mit der verifizierten E-Mail-Adresse beitreten, die zu ihrem Slack-Profil passt. Auf Anfrage schickt Setall ihnen den Link.
- Setall behält vor der Verknüpfung nur Ihre letzte private Nachricht für eine Stunde. Nach der Verknüpfung nennt Setall das Team und antwortet sofort. Senden Sie Nachrichten mit Dateien oder mehr als 4.000 Zeichen danach erneut. Liegt keine Nachricht vor, begrüßt Sie Setall mit Beispielen und verbundenen Tools.
- Nach der Verknüpfung zeigt Chat-Apps Chat öffnen, was den Bot öffnet.
- Nachrichten laufen in dem Team des Mitglieds, das den Verknüpfungscode angefordert hat.
- Dateien, die Sie senden: Fotos und Dokumente, mit oder ohne Bildunterschrift.
- Dateien, die Setall sendet, kommen als Anhänge an.
- Nutzen Sie die Freigabetasten oder tippen Sie deren Beschriftung ein. Bei einer einzelnen Aktion können Sie auch frei antworten. Nur Sie können sie beantworten, und eine Schaltfläche aus einer älteren Unterhaltung kann keine neue Anfrage beantworten.
- Passen die Empfänger oder andere Angaben einer Freigabe für eine verbundene App nicht auf eine Karte, sendet Setall zuerst alles in bis zu sechs nummerierten Nachrichten. Danach folgt eine kurze Karte. Prüfen Sie die Nachrichten und antworten Sie dann auf die Karte. Eine Antwort vor der Karte zählt nicht. Lässt sich eine Nachricht nicht senden, bricht Setall die Anfrage ab und gibt Ihnen einen Link zum Web-Chat. Längere Listen gehen ebenfalls in den Web-Chat.
- Ist nur der Nachrichtentext zu lang, zeigt die Karte den Anfang davon, und Setall sendet vorher nichts. Lassen Sie sich vor der Freigabe den vollständigen Text von Setall zeigen.
- Trennen: Wählen Sie unter Chat-Apps neben Telegram „Verwalten“, dann „Trennen“, und bestätigen Sie. Ergebnisse von Automatisierungen kommen dann nicht mehr in Telegram an.

Im Einzelchat können Sie Setall auch bitten, Ihr eigenes Konto zu trennen. Nach der Bestätigung antwortet Setall dort für dieses Team nicht mehr.

## Grenzen

- Nur private Chats. Erwähnt jemand Setall in einer Telegram-Gruppe, antwortet Setall höchstens einmal am Tag mit einem Link zum privaten Chat.
- Ein Telegram-Konto gehört immer nur einem Mitglied. Um es einem anderen Mitglied zu übergeben, prüfen Sie in Telegram beide Teamnamen und die anfragende E-Mail-Adresse. Antworten Sie innerhalb von fünf Minuten mit `/confirm_move` oder mit `/cancel_move`, um abzubrechen. Der bisherige Unterhaltungsverlauf wird nicht mitgenommen. Beide Befehle funktionieren auch mit dem @Benutzernamen dieses Bots. Setall meldet, wenn keine Verschiebung ansteht. Ist die Bestätigung abgelaufen, starten Sie die Verknüpfung erneut.
- Senden Sie eine [Sprachnachricht](files-and-code.md) oder Audiodatei mit oder ohne Begleittext. Setall antwortet schriftlich. Videos werden nicht transkribiert.
- Dateien, die Setall sendet, sind auf jeweils 25 MB begrenzt, und eingehende Dateien über 25 MB werden nicht abgerufen. Zusätzlich gelten die eigenen Grenzen von Telegram.
- Ein Entwurf zeigt, woran Setall arbeitet, und dann die entstehende Antwort. Wenn Setall den nächsten Schritt ankündigt, bleibt diese Zeile beim Start der Aktion sichtbar. Sonst oder bei der nächsten Aktualisierung sehen Sie für eine App aus dem Katalog etwa „Prüft Notion…“. Bei eigenen Verbindungen ist der Hinweis allgemein. Die endgültige Nachricht ersetzt den Entwurf. Automatisierungen senden nur ihr Ergebnis. Wenn Sie während der Bearbeitung Details ergänzen, kann Setall sie in der laufenden Antwort berücksichtigen.
- Antworten vermeiden Tabellen und nutzen kurze Absätze oder nummerierte Zeilen.

## Häufige Irrtümer

- „Wenn ich Telegram verknüpfe, bekomme ich ein neues Team.“ Nein. Nachrichten laufen in dem Team des Mitglieds, das den Verknüpfungscode angefordert hat.
- „Mein Web-Chat und Telegram teilen sich einen Verlauf.“ Nein. Jede App führt ihre eigene Unterhaltung. Dateien und Gedächtnis gelten übergreifend.
