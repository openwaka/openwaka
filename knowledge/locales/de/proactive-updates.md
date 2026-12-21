---
id: proactive-updates
title: Proaktive Updates
summary: Systemroutinen verwalten, die Vertretung in Slack einschalten und einen Nutzungsbericht für das Team erstellen.
source: 8ebd7147f59f
---

## Überblick

Der Statuscheck sucht gegen 09:00 und 15:00 Uhr in der Teamzeitzone nach blockierten Teamaufgaben. Ohne neue Nachricht seit dem letzten Durchlauf entfällt der Check. „Abläufe erkennen“ sucht nach wiederkehrender Arbeit, etwa Änderungen am selben Dokument oder manuellen Starts derselben Teamaufgabe. Die erste Prüfung erfolgt nach etwa zwei Werktagen. Nach jedem Vorschlag wächst der Abstand.

## Verfügbarkeit und Voraussetzungen

Alle Mitglieder sehen die Routinen. Nur Admins können sie pausieren oder fortsetzen, die Slack-Vertretung einschalten und Berichte lesen. Die Vertretung ist anfangs aus. Berichte erfordern eine aktive Abrechnung.

## Verwendung

Wählen Sie unter **Geplante Aufgaben → Systemroutinen** für jede Routine **Pausieren** oder **Fortsetzen**. Hinweise erscheinen im Webchat des ersten Admins. Vor der Einrichtung fragt Waka nach Inhalt, Zeitpunkt und Empfängern.

Aktivieren Sie unter **Mitglieder** die Option **Für abwesende Teammitglieder antworten**. Fragen Sie in einem bestätigten internen Slack-Kanal eine Person mit Abwesenheitsstatus, etwa „@Sam Wo ist das Vertriebshandbuch?“. Nennen Sie den Dokumenttitel. Waka kennzeichnet die Vertretung, verlinkt das Teamdokument und erläutert die Grenzen. Sobald Sam den Status entfernt und erneut schreibt, kann Waka eine private Zusammenfassung mit bis zu fünf Links zu den letzten Unterhaltungen senden.

Wählen Sie unter **Abrechnung → Berichte** die Option **Bericht erstellen**. **Neu erstellen** ersetzt den letzten Bericht. Er enthält Ausführungen, Kanäle, wiederkehrende Aufgaben und Credits der letzten 30 Tage. Die geschätzte Zeitersparnis beruht auf fünf Minuten pro geplanter Ausführung.

## Grenzen

In Slack-Teams mit höchstens zwei Mitgliedern und einer mindestens vier Tage alten Installation pausieren beide Routinen nach drei Tagen ohne menschliche Aktivität. Admins können sie fortsetzen. Kostenlose Teams überspringen Prüfungen nach 21 inaktiven Tagen und pausieren nach 84 Tagen. Die nächste Nachricht aktiviert den Zeitplan wieder. Manuelle Pausen und Pausen kleiner Teams bleiben bestehen. Für zahlende Teams gelten die Fristen von 21 und 84 Tagen nicht.

## Häufige Irrtümer

Routinen lassen sich weder bearbeiten noch löschen. Eine Pause betrifft nur die gewählte Routine. Ein Vorschlag richtet nichts automatisch ein. Waka erteilt für andere weder Freigaben noch trifft es Entscheidungen. Ohne eindeutige Quelle bleibt Waka still.
