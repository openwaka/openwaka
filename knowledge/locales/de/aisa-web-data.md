---
id: aisa-web-data
title: Aktuelle Webdaten und kostenpflichtige AIsa-Aufrufe
summary: Setall sucht selbst im Web und nutzt kostenpflichtige AIsa-Aufrufe für Live-Daten zu Unternehmen, Preisen, Social Media und Finanzen und zum Erstellen von Bildern und Videos, mit Preis vorab.
---

## Überblick

Setall kann selbst im öffentlichen Web suchen und öffentliche Seiten lesen. Für tiefere oder strukturierte Informationen nutzt er AIsa, einen eingebauten Katalog kostenpflichtiger Live-Datendienste: Nachrichten, Wetter, Produkte, Preise und Marktplätze, Unternehmen und Personen, SEO, Finanzen und Aktien sowie Social Media. AIsa bietet außerdem kostenpflichtige Dienste zum Erstellen von Inhalten, etwa Bilder und kurze Videos. Setall zitiert Quellen genau und sagt, was er nicht prüfen konnte.

Bei mehreren Abfragen zeigt Setall für jede einzelne, was der Dienst gefunden hat und wo sich das Ergebnis nicht bestätigen lässt. Ein leeres Ergebnis bedeutet, dass der Dienst die Abfrage abgeschlossen und keine Treffer gefunden hat. Schlagen einzelne Abfragen fehl, bleiben die übrigen Ergebnisse verfügbar. Setall gibt an, welche Abfragen Sie nach einer Korrektur der Eingabe, nach Wiederherstellung des Zugriffs, mit neuem Guthaben oder nach Ablauf einer vorübergehenden Anfragebegrenzung wiederholen können. Liefert der Dienst widersprüchliche Antworten zu einer Abfrage oder fehlt ihr Status, zählt der Angebotspreis zum Budget. Die tatsächlichen Kosten bleiben unbestätigt. Setall sperrt einen erneuten kostenpflichtigen Versuch im selben Chat oder im selben geplanten Lauf mit Budget.

## Verfügbarkeit und Voraussetzungen

AIsa ist eingebaut: Niemand muss ein Konto verbinden. Es funktioniert nur, wenn für die Installation ein AIsa-Schlüssel eingerichtet ist. Ohne ihn kann Setall weiterhin im Web suchen und einen öffentlichen Link lesen, den Sie senden, aber die Daten- und Erstellungsdienste von AIsa nicht nutzen. Die Verwaltung der Werbe- und Social-Media-Konten des Teams nutzt denselben Schlüssel, aber ein Team-Admin verbindet jedes Konto zuerst; siehe [Werbekampagnen](ad-campaigns.md) und [Social-Media-Beiträge](social-media.md).

Einen Datendienst finden, lesen, was er braucht, und eine Kostenschätzung einholen ist kostenlos. Eine Abfrage auszuführen kostet pro Aufruf. Wo die Abrechnung aktiviert ist, werden die Kosten vom gemeinsamen Guthaben des Teams abgezogen.

## Verwendung

Stellen Sie Ihre Frage in einfachen Worten, zum Beispiel „Was sind aktuell die meistverkauften Stehpulte bei Amazon?“. Setall findet einen passenden Datendienst, prüft seine genauen Eingaben, holt eine Kostenschätzung für die geplanten Aufrufe ein und führt sie dann aus. Setall wählt den kleinsten Aufruf, der die Frage beantworten kann.

Kleine Abfragen laufen, ohne Sie zu unterbrechen. Setall bittet vorher um Ihre Freigabe, wenn ein neuer Stapel die Gesamtsumme Ihrer Anfrage über das automatische Limit (standardmäßig 0,30 US-Dollar) heben würde. Diese Summe schließt frühere Stapel derselben Anfrage ein. Die Karte zeigt die geschätzte Summe für den neuen Stapel und eine Vorschau auf bis zu fünf Abfragen mit Angaben wie Domains oder Beispiel-Stichwörtern. Bei größeren Stapeln zeigt sie außerdem, wie viele weitere Abfragen Sie freigeben würden. Nur das Mitglied, das gefragt hat, kann freigeben. Ist eine kostenpflichtige Abfrage nur eine Ergänzung, schickt Setall zuerst die vorhandenen Ergebnisse und bietet sie dann mit Preis an.

Wählen Sie **Freigeben** nur für diesen Stapel, **Bis 400 Credits freigeben** (oder den angezeigten Betrag) für ein Gesamtbudget oder **Ablehnen**. Sie können auch einen bestimmten Betrag bis 100 US-Dollar nennen, etwa „Nutze für diese Recherche ein Budget von 1.000 Credits.“ Bestätigen Sie den Betrag auf der Karte. Bei aktiver Abrechnung zeigen Karten und Budgets Credits an, sonst US-Dollar.

Das Budget gilt sieben Tage lang nur für Sie in dieser Unterhaltung oder diesem Slack-Thread. Es schließt frühere Ausgaben und ausstehende Abfragen ein. Innerhalb dieses Budgets gelten die Standardlimits nicht mehr. Würden die nächsten Abfragen das verbleibende Budget übersteigen, zeigt Setall den bereits verbrauchten Betrag an und fragt erneut. Eine Änderung des Budgets behält frühere Abbuchungen bei. Geplante Automatisierungen haben eigene Budgets.

## Grenzen

- Setall kann nur Aufrufe ausführen, die er in derselben Anfrage veranschlagt hat, mit genau denselben Eingaben. Schlägt eine neue Preisanfrage für dieselbe Abfrage fehl, muss Setall vor der Ausführung erneut einen Preis einholen.
- Ein Stapel enthält höchstens 20 Aufrufe.
- Videoerstellung und andere lang laufende Aufträge werden erst fertig, nachdem Setall geantwortet hat, und werden abgebucht, wenn sie fertig sind, nicht beim Start. Setall reserviert beim Start den veranschlagten Betrag; er zählt einmal zu Ihrem Budget, und den Fortschritt abzufragen ist kostenlos. Dem Team werden die endgültigen Kosten berechnet; sie können niedriger oder höher sein als der reservierte Betrag. Ein fehlgeschlagener oder abgebrochener Auftrag wird nicht berechnet. Reserviertes Guthaben lässt sich nicht ausgeben und löst kein automatisches Aufladen aus. Deckt es das gesamte restliche Guthaben, pausieren neue Anfragen, bis die Aufträge fertig sind oder Guthaben aufgeladen wird. Die Abrechnung zeigt das Guthaben vor Abzug der reservierten Beträge.
- Gibt es für eine Abfrage keine Preisobergrenze, warnt die Freigabekarte vor möglichen Mehrkosten, auch bei einer Schätzung von null.
- Automatisierungen können Sie nicht um die Freigabe einer bezahlten Abfrage bitten. Standardmäßig wird eine Abfrage, die den Lauf über 0,30 US-Dollar bringen würde, bei einer Automatisierung nach Zeitplan abgelehnt, es sei denn, Sie geben beim Erstellen oder Bearbeiten der Automatisierung vorab ein AIsa-Datenbudget pro Lauf frei. Ein Budget von 0 für die Automatisierung blockiert kostenpflichtige oder unbegrenzte Abfragen. Durch ein Ereignis gestartete Automatisierungen können keine kostenpflichtigen Abfragen ausführen.
- Ist die Abrechnung aktiv, lehnt Setall eine Abfrage ab, deren Kostenschätzung höher ist als das verbleibende Guthaben des Teams, und sagt Ihnen, dass das Team nicht genug Guthaben hat. Erreicht das Guthaben null, kann Setall keine Anfragen mehr annehmen, bis Guthaben aufgeladen wird. Admins erhalten einen Link zur Seite Abrechnung, andere Mitglieder werden gebeten, sich an einen Admin zu wenden.
- Läuft ein kostenpflichtiger Aufruf in ein Zeitlimit, kann er trotzdem gelaufen und abgebucht worden sein. Im Chat und in automatischen Läufen mit Budget blockiert Setall eine Wiederholung desselben Aufrufs mit Zeitüberschreitung und pausiert weitere kostenpflichtige Aufrufe nach zwei unbegrenzten Stapeln mit Zeitüberschreitung im selben Lauf.
- Wenn Sie Setall stoppen, während eine kostenpflichtige Abfrage läuft, kann die Abfrage trotzdem fertig werden und wird zu den tatsächlichen Kosten abgebucht. Setall blockiert dieselbe Abfrage, bis die erste beendet ist, höchstens etwa vier Minuten lang. Wird sie danach erneut ausgeführt, wird sie erneut abgebucht.
- Lehnt ein Dienst eine Abfrage oder eine Preisanfrage ab, kann Setall den Grund nennen, sofern der Dienst eine Erklärung liefert, die Setall weitergeben darf. Andernfalls teilt Setall Ihnen mit, was sich nicht prüfen ließ.

## Häufige Irrtümer

- „Jede Webabfrage ist ein kostenpflichtiger AIsa-Aufruf.“ Normale Websuchen und das Lesen eines öffentlichen Links nutzen AIsa nicht. Daten- und Erstellungsaufrufe von AIsa schon.
- „Setall kann die Freigabe überspringen, wenn ich es sage.“ Freigaben über den Limits sind für die Person, die gefragt hat, immer nötig.
- „Eine Kostenschätzung ist ein fester Preis.“ Sie ist nur ein Schätzwert.
- „AIsa braucht ein verbundenes Konto.“ Es braucht nur den Schlüssel der Installation, keine Verbindung pro Mitglied.
