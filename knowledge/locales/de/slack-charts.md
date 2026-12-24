---
id: slack-charts
title: Diagramme in einer Slack-Unterhaltung ansehen
summary: Bitten Sie Waka um ein Balken-, Linien-, Flächen- oder Kreisdiagramm und sehen Sie es direkt im Slack-Thread oder in einem geplanten Bericht.
source: 6760c5345ed0
---

## Überblick

Wenn wenige Zahlen als Bild klarer sind, postet Waka ein natives Slack-Diagramm in der Unterhaltung und schreibt das Fazit darunter. Sie können ein Balken-, Linien-, Flächen- oder Kreisdiagramm wählen.

## Verfügbarkeit und Voraussetzungen

Diagramme funktionieren in [Slack](channel-slack.md)-DMs und internen Kanälen, in denen Waka ohne Prüfung antwortet. Auch geplante Berichte dorthin können sie enthalten. Sie müssen Slack nicht neu verbinden.

## Verwendung

1. Schreiben Sie im Thread: „@Waka, zeig die Bestellungen dieses Monats nach Region als Balkendiagramm.“
2. Für einen regelmäßigen Bericht: „Poste hier jeden Montag um 9 Uhr die Anmeldungen der letzten Woche als Liniendiagramm.“
3. Um ein Diagramm zu ändern, bitten Sie um einen anderen Typ, andere Beschriftungen oder weniger Gruppen. Waka postet ein neues.

## Grenzen

- Ein Diagramm zeigt höchstens 12 Reihen mit je 20 Punkten oder einen Kreis mit 12 Segmenten.
- Bitten Sie bei mehr Daten oder für ein interaktives Diagramm um ein [Online-Doc](online-docs.md).
- In Kanälen mit Externen oder Gästen, deren Antworten geprüft werden, gibt es keine Diagramme. Waka nutzt dann eine Tabelle.

## Häufige Irrtümer

Ein Diagramm zeigt die Zahlen zum Zeitpunkt des Beitrags. Es aktualisiert sich nicht, wenn sich die Daten ändern. Bitten Sie um ein neues oder planen Sie es ein.
