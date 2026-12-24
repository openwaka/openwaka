---
id: slack-canvas
title: Gemeinsam an einem Slack-Canvas arbeiten
summary: Lassen Sie Waka ein Dokument in ein Slack-Canvas umwandeln, ein Canvas zusammenfassen oder einen Absatz per Kommentar bearbeiten. Erfahren Sie, wer es lesen und bearbeiten kann.
source: 635e5493a0cd
---

## Überblick

Waka erstellt ein Canvas in Slack und antwortet mit dem Link. Alle im Kanal oder in der Gruppen-Direktnachricht erhalten Bearbeitungsrechte. Bei einer Anfrage per Einzel-Direktnachricht oder Canvas-Kommentar teilt Waka das neue Canvas nur mit Ihnen.

## Verfügbarkeit und Voraussetzungen

Fragen Sie in einem [Slack](channel-slack.md)-Chat, in dem nur bestätigte Teammitglieder sind. Für ein eigenständiges Canvas brauchen Sie einen kostenpflichtigen Slack-Tarif. Im kostenlosen Tarif können Sie um ein Waka-Doc bitten. Wurde Slack vor Einführung dieser Funktion verbunden, muss ein Team-Admin Slack einmal unter **Chat-Apps** neu verbinden.

## Verwendung

1. Hängen Sie einen Bericht an und schreiben Sie „@Waka, mach daraus ein Canvas.“
2. Öffnen Sie den Link, markieren Sie einen Absatz und kommentieren Sie „@Waka, kürze diesen Absatz.“ Waka ändert den Absatz und antwortet im Thread mit dem neuen Wortlaut.
3. Für ein anderes Canvas fügen Sie den Link ein und bitten um eine Zusammenfassung, einen neuen Titel oder eine Änderung. Zitieren Sie genug Text, um einen Absatz, eine Überschrift, einen Listeneintrag oder eine Tabellenzelle eindeutig zu bestimmen.

## Grenzen

- Sie und Waka brauchen Zugriff. Waka kann das Canvas nur bearbeiten, wenn Sie es auch dürfen. Im Kanal oder in der Gruppen-Direktnachricht muss es auch dort sichtbar sein. Teilen Sie es dort oder fragen Sie per Einzel-Direktnachricht.
- Waka bearbeitet keine mit anderen Unternehmen geteilten Canvases. In Slack-Connect-Kanälen und geplanten Aufgaben sind Canvas-Anfragen nicht verfügbar.
- Wer ein Canvas öffnen kann, kann auch die Kommentare lesen. Haben Gäste, ein anderes Unternehmen oder ein privater Kanal ohne Waka Zugriff, nutzt Waka in Kommentaren keine Teamressourcen und bearbeitet das Canvas nicht.
- Beim Umwandeln einer Seite gehen Gestaltung und interaktive Diagramme verloren. Verwenden Sie Überschriften bis Ebene drei und Tabellen mit höchstens 300 Zellen. Bei sehr langen Canvases liest Waka unter Umständen nur den Anfang.

## Häufige Irrtümer

Wenn sich der markierte Text ändert, verschwindet die Kommentarmarkierung. Der Thread bleibt bestehen. Zitieren Sie für weitere Änderungen den neuen Text. Änderungen gelten sofort ohne Freigabekarte. Slack speichert den Versionsverlauf.
