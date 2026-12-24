---
id: slack-lists
title: Aufgaben in einer Slack-Liste verfolgen
summary: Erstellen Sie eine Slack-Liste mit Zuständigkeiten und Fristen, ergänzen Sie Anfragen, haken Sie Aufgaben ab und finden Sie überfällige Aufgaben. Wer darf die Liste sehen und bearbeiten?
source: 68f2b4e5035f
---

## Überblick

Waka erstellt aus Aufgaben eine Slack-Liste und antwortet mit dem Link. Alle im Kanal oder in der Gruppen-DM dürfen sie bearbeiten. In einer Einzel-DM oder einem Canvas-Kommentar teilt Waka die neue Liste nur mit Ihnen.

## Verfügbarkeit und Voraussetzungen

Fragen Sie in einem internen [Slack](channel-slack.md)-Chat mit ausschließlich verifizierten Vollmitgliedern. Listen erfordern einen kostenpflichtigen Slack-Tarif. Im kostenlosen Tarif können Sie ein Waka-Doc oder eine Tabelle anfordern. Bei älteren Verbindungen muss ein Team-Admin Slack einmal unter **Chat-Apps** neu verbinden.

## Verwendung

1. Senden Sie das Besprechungsprotokoll und bitten Sie „@Waka, erstelle eine Slack-Liste dieser Aufgaben mit Zuständigkeiten, Fristen und einem Kontrollkästchen für erledigte Aufgaben.“
2. Fügen Sie den Link ein und schreiben Sie „Ergänze Danas Anfrage“ oder „Markiere die ersten beiden Aufgaben als erledigt“. Erwähnen Sie bei Namensgleichheit die zuständige Person mit @.
3. Fragen Sie „Welche Aufgaben sind noch offen und überfällig?“ Waka kann auch einzelne Zeilen entfernen.

## Grenzen

- Sie und Waka brauchen Zugriff. In Kanälen und Gruppen-DMs muss die Liste dort sichtbar sein. Waka darf sie nur bearbeiten, wenn Sie das dürfen und keine externen oder ungeprüften Freigaben bestehen.
- In Slack Connect, Chats mit Gästen und geplanten Aufgaben sind Listen nicht verfügbar.
- Waka fügt bis zu 50 Zeilen auf einmal hinzu und kann Text, Zahlen, Daten, Kontrollkästchen, Auswahlwerte, Vollmitglieder des Workspace und Links eintragen. Andere Spalten sind schreibgeschützt. Lange Werte können gekürzt erscheinen.

## Häufige Irrtümer

Änderungen gelten sofort ohne Freigabekarte. Unterbricht Slack den Vorgang, können einzelne Zeilen bereits geändert sein. Prüfen Sie die Liste, bevor Sie eine unbestätigte Änderung wiederholen. Falls die Freigabe fehlschlägt, kann die neue Liste leer und privat bleiben.
