---
id: watch-pages
title: Eine öffentliche Seite oder einen Feed beobachten
summary: Waka prüft regelmäßig eine öffentliche Webseite, einen RSS- oder Atom-Feed und meldet sich nur, wenn sich ändert, wonach Sie gefragt haben.
source: 10fb43404060
---

## Überblick

Waka liest die Seite oder den Feed immer wieder und meldet sich, wenn sich etwas ändert, das Sie interessiert, zum Beispiel ein Preis, eine offene Stelle oder ein neuer Beitrag. Eine Seitenüberwachung ist eine [Automatisierung](event-triggers.md), die startet, wenn sich die Seite ändert.

## Verfügbarkeit und Voraussetzungen

Richten Sie sie im Chat ein. Der öffentliche Link muss ohne Anmeldung und JavaScript lesbar sein. Das Team sieht die Überwachung.

## Verwendung

1. Schreiben Sie „Beobachte diese Preisseite und melde Preisänderungen“ oder senden Sie einen RSS- oder Atom-Feed, um von neuen Beiträgen zu erfahren.
2. Eine gewünschte Beobachtung startet direkt. Wenn Waka [zuerst fragt](approval-modes.md), prüfen Sie Adresse, Intervall und Ziel und geben einmal frei. Standard ist eine Stunde, möglich sind 10 Minuten (manchmal 30) bis 7 Tage.
3. Fehlt der gewünschte Teil im gelesenen Text, sagt Waka Ihnen das sofort.
4. Sie finden die Überwachung unter **Automatisierungen**. Die Zeile zeigt Website, Intervall, letzte Prüfung und Fehler. Im Menü können Sie sie pausieren, fortsetzen oder löschen.

## Grenzen

- Eine unveränderte Seite verbraucht kein Guthaben, auch wenn „vor 5 Minuten“ weiterläuft. Jede andere Änderung prüft ein Agent. Das kostet Guthaben. Er meldet nichts, wenn es nicht das ist, wonach Sie gefragt haben.
- Nach 10 solchen Prüfungen in Folge erhalten Sie einmal privat Bescheid. Lassen Sie seltener prüfen oder beenden Sie die Überwachung, wenn sie zu viel kostet. Auch nach drei Lesefehlern in Folge erhalten Sie einmal privat Bescheid. Die Prüfungen laufen weiter. Die Hinweise kommen im Web-Chat, per verknüpfter Slack-DM und im privaten Chat an, den Sie für Ergebnisse gewählt haben.
- Schlägt ein Lauf fehl, meldet die nächste Prüfung die Änderung erneut.
- Ein Skript hat für eine beobachtete Seite bis zu 30 Sekunden.
- Adresse und Intervall bleiben fest. Bitten Sie Waka für andere Werte, die Überwachung neu anzulegen, und löschen Sie die alte.

## Häufige Irrtümer

- Keine Nachricht heißt nicht, dass Waka aufgehört hat. Unter **Automatisierungen** sehen Sie die letzte Prüfung.
- Wenn Sie eine Überwachung pausieren und fortsetzen, beginnt Waka mit der Seite, wie sie dann ist. Änderungen aus der Zwischenzeit werden nicht gemeldet.
