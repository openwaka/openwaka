---
id: event-triggers
title: Auf Webhooks und Slack-Nachrichten reagieren
summary: Waka kann auf neue Bestellungen oder Slack-Nachrichten reagieren. Prüfen Sie die Vorschau und erfahren Sie, wer die Aktionen sehen und verwalten darf.
source: 2ccfee752021
---

## Überblick

Waka kann reagieren, sobald eine App ein Update sendet oder jemand in Slack schreibt. Die Quelle bestimmt, wo Waka auf Ereignisse achtet. Die Aktion legt fest, was dann passiert. So kann Waka etwa Bestellungen markieren, bei denen ein Anruf nötig ist. Das Ergebnis erhält der Ersteller im privaten Webchat.

## Verfügbarkeit und Voraussetzungen

Nutzen Sie einen internen Chat, in dem Sie angemeldet oder mit Ihrem Konto verknüpft sind. Verbinden Sie Slack und laden Sie Waka in den Kanal ein. Richten Sie Slack-Aktionen im privaten Chat ein. Nur Sie können diese Aktionen sehen und verwalten. Das gilt auch gegenüber Admins. Gemeinsame Webhook-Aktionen sieht das ganze Team. Ersteller und Admins können sie verwalten.

## Verwendung

1. Bitten Sie Waka etwa „Melde neue Bestellungen mit mehr als einer Woche Lieferzeit“ oder „Achte in #vertrieb auf Angebotsanfragen“. Prüfen Sie die Quelle und die Anweisung vor der Freigabe.
2. Öffnen Sie bei einem Webhook den Einrichtungslink im privaten Webchat. Melden Sie sich an und wählen Sie **Zugangsdaten anzeigen**. Kopieren Sie die Angaben in die sendende App. Kann sie Updates nicht signieren, bitten Sie beim Einrichten um eine Adresse mit gemeinsamem Token. Halten Sie die gesamte Adresse geheim.
3. Testen Sie die Aktion mit einer Beispielbestellung. Die Vorschau zeigt den Antwortentwurf, ohne etwas zu senden oder in anderen Apps zu ändern. Ein echter Test erfordert Ihre Freigabe.
4. Wählen Sie unter **Geplante Aufgaben** den Bereich **Ereignisaktionen**. Öffnen Sie eine Zeile, um den letzten Lauf zu prüfen oder die Aktion zu pausieren, fortzusetzen oder zu löschen. **Neuer Einrichtungslink** ersetzt den alten Link. Jeder Link gilt einmal innerhalb von 30 Minuten.

## Grenzen

Wählen Sie einen oder alle geeigneten Kanäle mit Lesezugriff. Waka überspringt Bots, Direktnachrichten, unternehmensübergreifende Kanäle, Kanäle mit Gästen und solche, die sich nicht verifizieren lassen. Jede Quelle akzeptiert bis zu 240 Updates pro Minute. Pro Team dürfen bis zu 240 Läufe warten oder laufen. Nach drei Fehlern in Folge pausiert Waka die Aktion. Beheben Sie den Fehler vor dem Fortsetzen.

## Häufige Irrtümer

Beim Löschen entfällt auch der Verlauf dieser Aktion. Andere Aktionen derselben Quelle laufen weiter. Mit einem neuen Link lassen sich dieselben Zugangsdaten erneut anzeigen. Die in Ihrer App gespeicherten Daten bleiben gültig.
