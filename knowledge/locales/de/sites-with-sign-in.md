---
id: sites-with-sign-in
title: Websites mit Anmeldung
summary: Bitten Sie um eine Website, auf der sich Team oder Kunden per E-Mail anmelden und Daten eingeben. Erfahren Sie, wer was sieht und wie Sie sie ändern, wiederherstellen oder löschen.
---

## Überblick

Waka kann eine Website erstellen, auf der sich Personen anmelden und Daten eingeben, zum Beispiel ein Kundenportal, ein Antragsformular fürs Büro oder eine Bestellliste, die Lieferanten aktuell halten. Sie sagen im Chat, was Sie brauchen. Waka erstellt die Website, veröffentlicht sie und antwortet mit einem Link. Die Eingaben werden gespeichert und bleiben erhalten, wenn Sie die Website später ändern.

Die Website steht mit der Kennzeichnung **Website** auf der Seite Docs und hat eine eigene Webadresse. Bei neuen Websites und Änderungen verwendet Waka für die Anmeldung die Sprache der Inhalte und behält Ihre Sprachwahl bei. Auf Wunsch gilt die Browsersprache. Das gilt auch, wenn die Sprache unklar ist, nicht unterstützt wird oder in einer wiederhergestellten Version fehlt. Ist keine passende Übersetzung verfügbar, erscheint die Anmeldung auf Englisch.

Wenn Sie nur Zahlen aus einem verbundenen Konto zeigen möchten, ohne dass jemand etwas eingibt, bitten Sie um eine [Website mit Live-Daten](sites.md).

## Verfügbarkeit und Voraussetzungen

- Websites mit Anmeldung stehen berechtigten Teams automatisch offen (je nach Instanz allen Teams oder Team-Tarifen). Wenn Waka keine erstellen kann, prüfen Sie Ihren Tarif unter [Abrechnung](credits-and-billing.md) oder fragen Sie die betreibende Person. Hosting und Datenbank kosten keine zusätzlichen Credits neben den normalen Chat-Schritten; Betreiber können ein Limit pro Team festlegen.
- Fragen Sie im Direktchat mit Waka oder in einem Raum, den nur Ihr Team lesen kann. In Räumen mit Gästen oder anderen Firmen und in Automatisierungen lassen sich diese Websites weder erstellen noch ändern.
- Wer die Website erstellt hat und die Team-Admins können sie ändern, wiederherstellen, teilen oder löschen und ihre Kunden und Daten im Chat verwalten.

## Verwendung

**Um eine Website bitten.** „Erstelle eine Website, auf der Kunden ihre Projekte sehen, jede Lieferung freigeben und Kommentare hinterlassen. Studio A ist ana@studio-a.example.“ Sagen Sie, wer sie nutzt und was diese Personen sehen und eingeben sollen. Waka zeigt eine Karte mit dem Titel, den Kunden und dem Chat, der Nachrichten erhält. Ohne Ihre Freigabe wird nichts veröffentlicht.

**Anmelden.** Öffnen Sie die Adresse, geben Sie Ihre E-Mail-Adresse ein und dann den Code, den Sie erhalten. Ein Passwort gibt es nicht. Teammitglieder nutzen die E-Mail-Adresse ihres Waka-Kontos. Kunden nutzen die Adresse, die Sie Waka genannt haben, und brauchen kein Waka-Konto.

**Wer was sieht.** Teammitglieder, die die Website öffnen können, sehen und ändern alle Daten. Ein Kunde sieht und ändert nur die Daten des eigenen Kundenkontos, meist der eigenen Firma. Zu einem Kundenkonto können mehrere Personen gehören.

**Kunden hinzufügen oder entfernen.** „Gib leo@studio-b.example Zugriff für Studio B.“ „Entferne Ana aus dem Kundenportal.“ Waka bittet um Ihre Freigabe. Wer entfernt wird, verliert den Zugriff sofort, auch während einer laufenden Anmeldung. Steht eine E-Mail-Adresse nicht auf der Kundenliste, sagt Waka Ihnen das.

**Teammitglieder auswählen.** Mit **Teilen** auf der Seite Docs öffnen Sie die Website für das ganze Team oder für einzelne Personen. Wer das Team verlässt, verliert den Zugriff.

**Live-Daten aus einem verbundenen Konto anzeigen.** Sagen Sie Waka, welches verbundene Konto und welche Felder angezeigt werden sollen, zum Beispiel „Zeige jedem Kunden seine Ausgaben der letzten 7 Tage neben dem Freigabeformular“. Waka prüft den Abruf einmal und listet Konto, Felder und Kundenzuordnung auf der Freigabekarte auf. Kunden sehen nur Zeilen ihres eigenen Kontos; Teammitglieder sehen alle. Schlägt eine Aktualisierung fehl, zeigt die Seite den letzten Stand; wird das Konto getrennt, meldet sie ohne Fehler, dass keine Updates mehr kommen. Wenn die Daten aus einem Tabellenblatt stammen, wählen Sie jeweils einen Bereich mit Daten in Zeilen und Spaltennamen in der ersten Zeile. Jede angezeigte oder zur Kundenzuordnung verwendete Spalte braucht einen nicht leeren Textnamen ohne Punkt, der nur einmal vorkommt.

**Eigene Domain verbinden.** Nutzen Sie **Eigene Domain** unter **Teilen** im Web oder bitten Sie Waka im Chat („Verbinde portal.example.com mit dem Kundenportal“). Übertragen Sie die DNS-Einträge zu Ihrem Domain-Anbieter und klicken Sie innerhalb von zwei Stunden auf **Erneut prüfen** (oder bitten Sie Waka darum). Zertifikat und Anmeldung werden automatisch eingerichtet. Nach dem Entfernen bleibt die eigene Adresse der Website gültig. Jedes Team teilt sich ein Limit von 20 eigenen Domains für Docs und Websites.

**Ändern (mit Vorschau).** „Ergänze bei jeder Lieferung ein Fälligkeitsdatum.“ Waka erstellt zuerst eine Vorschau unter einer eigenen Vorschau-Adresse mit separater Datenbank. Nur Ersteller und Team-Admins können die Vorschau öffnen; Kunden und andere Teammitglieder sehen weiterhin die Live-Version, und echte Daten bleiben unberührt. Auf der Seite Docs oder im Chat können Sie die Vorschau anschließend live schalten oder verwerfen. Sie können Waka auch bitten, direkt live zu veröffentlichen. Gespeicherte Daten bleiben erhalten. Bei einer Aktualisierung oder Vorschau können Sie die Website gleichzeitig umbenennen. Prüfen Sie den alten und den neuen Namen auf derselben Freigabekarte. Der Name der Vorschau gilt für die Live-Website erst nach der Veröffentlichung.

**Daten im Chat nutzen.** „Welche Kunden haben ihre Lieferung noch nicht freigegeben?“ Waka sieht für Sie nach. Bevor es Daten ändert, bittet es um Ihre Freigabe.

**An Ihre Marke anpassen.** „Nimm unser Grün und eine Serifenschrift für Überschriften.“ Eine Website beginnt mit dem schlichten Aussehen von Waka und folgt Ihrem [Markenkit](personalization-and-brand-kit.md), falls Sie eines haben. Die Anmeldeseite ändert sich mit.

**Nachrichten erhalten.** Die Website kann in den Chat schreiben, in dem Sie um sie gebeten haben, zum Beispiel wenn ein Kunde eine Lieferung freigibt. Sagen Sie Waka, worüber Sie informiert werden möchten. Wenn Sie keine Nachrichten mehr möchten, löschen Sie die Automatisierung dafür. Die Website läuft weiter und lässt sich weiterhin ändern.

**Frühere Version wiederherstellen.** Öffnen Sie die Website auf der Seite Docs, wählen Sie unter **Versionsverlauf** eine Version und dann **Diese Version wiederherstellen**. Sie können auch Waka darum bitten. Nur die Website selbst wird zurückgesetzt. Die gespeicherten Daten bleiben, wie sie jetzt sind. Das dauert bis zu zwei Minuten.

**Löschen.** Beim Löschen werden die Website, alle Versionen und alle eingegebenen Daten entfernt. Das ist endgültig.

## Grenzen

- Alle müssen sich anmelden, auch über eine eigene Domain. Für diese Websites gibt es keinen öffentlichen Link.
- Sie lassen sich nicht als PDF oder HTML herunterladen.
- Live-Daten aus verbundenen Konten sind auf der Website schreibgeschützt; Besucher können das verbundene Konto dort nicht ändern.
- Pro Website gibt es jeweils nur eine Vorschau. Eine neue Vorschau ersetzt die vorherige, und eine Live-Veröffentlichung oder Wiederherstellung entfernt offene Vorschauen. Schlägt die Veröffentlichung fehl, bleibt die vorherige Version online.
- Frühere Versionen lassen sich nicht öffnen. Unter der Adresse läuft immer die neueste.
- Ein Teammitglied ohne bestätigte E-Mail-Adresse in Waka kann sich nicht anmelden.

## Häufige Irrtümer

- „Kunden brauchen ein Waka-Konto.“ Nein. Es genügt die E-Mail-Adresse, die Sie Waka genannt haben.
- „Eine alte Version bringt alte Daten zurück.“ Nein. Geänderte oder entfernte Daten bleiben so.
- „Eine Änderung der Website löscht die Eingaben.“ Nein. Das geschieht nur, wenn Sie die Website löschen.
- „Kunden füge ich unter Teilen hinzu.“ Teilen ist für Teammitglieder. Bitten Sie Waka im Chat, einen Kunden hinzuzufügen oder zu entfernen.
