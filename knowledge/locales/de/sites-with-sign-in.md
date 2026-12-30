---
id: sites-with-sign-in
title: Websites mit Anmeldung
summary: Bitten Sie um eine Website, auf der sich Team oder Kunden per E-Mail anmelden und Daten eingeben. Erfahren Sie, wer was sieht und wie Sie sie ändern, wiederherstellen oder löschen.
---

## Überblick

Bitten Sie Waka um ein Kundenportal, ein Antragsformular oder eine Bestellliste. Waka veröffentlicht die Website und sendet den Link im Chat. Bei Änderungen bleiben die Eingaben erhalten.

In Docs finden Sie die **Website** mit eigener Adresse, etwa einer Subdomain von openwaka.ai. Alte Links funktionieren weiterhin. Die Anmeldung erscheint in der Sprache der Website. Ist diese unbekannt oder wird sie nicht unterstützt, gilt die Browsersprache.

Wenn Sie nur Zahlen aus einem verbundenen Konto zeigen möchten, ohne dass jemand etwas eingibt, bitten Sie um eine [Website mit Live-Daten](sites.md).

## Verfügbarkeit und Voraussetzungen

- Die Verfügbarkeit hängt von Installation und Tarif ab. Prüfen Sie die [Abrechnung](credits-and-billing.md) oder fragen Sie den Betreiber nach Teamlimits. Credits fallen nur für die Chat-Schritte an. Hosting und Datenbank sind enthalten.
- Fragen Sie im Direktchat mit Waka oder in einem Raum, den nur Ihr Team lesen kann. In Räumen mit Gästen oder anderen Firmen und in Automatisierungen lassen sich diese Websites weder erstellen noch ändern.
- Wer die Website erstellt hat und die Team-Admins können sie ändern, wiederherstellen, teilen oder löschen und ihre Kunden und Daten im Chat verwalten.

## Verwendung

**Website anfragen.** „Erstelle ein Portal für Lieferfreigaben und Kommentare. Studio A ist ana@studio-a.example.“ Prüfen Sie Titel, Kunden und Zielchat auf der Karte. Waka veröffentlicht erst nach Ihrer Freigabe.

**Anmelden.** Geben Sie Ihre E-Mail-Adresse und den zugesandten Code ein. Melden Sie sich für jede Website und Adresse einzeln an. Wenn Waka den Code sendet, steht der Name der Website im Betreff. Teammitglieder nutzen ihre Waka-Adresse, Kunden ihre eingeladene Adresse ohne Waka-Konto.

**Zugriff.** Berechtigte Teammitglieder sehen und ändern alle Daten. Kunden sehen und ändern nur Daten ihres Kundenkontos, das mehrere Personen teilen können.

**Kunden verwalten.** „Gib leo@studio-b.example Zugriff für Studio B.“ „Entferne Ana.“ Nach Ihrer Freigabe endet der Zugriff sofort, auch bei laufender Sitzung. Waka meldet unbekannte Adressen.

**Teammitglieder auswählen.** Mit **Teilen** auf der Seite Docs öffnen Sie die Website für das ganze Team oder für einzelne Personen. Wer das Team verlässt, verliert den Zugriff.

**Live-Daten anzeigen.** Nennen Sie Konto und Felder. „Zeige jedem Kunden seine Ausgaben neben dem Formular.“ Waka prüft den Abruf und zeigt Konto, Felder und Kundenzuordnung zur Freigabe. Bei Fehlern sehen Sie den letzten Stand. Nach dem Trennen des Kontos meldet die Seite den Aktualisierungsstopp. Nutzen Sie pro Tabelle einen Bereich mit Daten in Zeilen. Geben Sie in der ersten Zeile jeder angezeigten oder zur Zuordnung genutzten Spalte einen eindeutigen Textnamen ohne Punkt.

**Eigene Domain verbinden.** Wählen Sie **Teilen** → **Eigene Domain** oder fragen Sie Waka im Chat. Übertragen Sie die DNS-Einträge zum Anbieter und wählen Sie binnen zwei Stunden **Erneut prüfen**. Zertifikat und Anmeldung sind automatisch eingerichtet. Nach dem Entfernen bleibt die ursprüngliche Adresse gültig. Pro Team sind 20 eigene Domains für Docs und Websites möglich.

**Ändern.** „Ergänze ein Fälligkeitsdatum.“ Die Vorschau hat eine eigene Adresse und Datenbank. Nur Ersteller und Admins sehen sie. Alle anderen nutzen die Live-Version weiter. Veröffentlichen oder verwerfen Sie die Vorschau in Docs oder im Chat. Auch direktes Veröffentlichen ist möglich. Prüfen Sie bei einer Umbenennung beide Namen auf der Karte. Der neue Name gilt erst ab Veröffentlichung.

**Daten im Chat nutzen.** „Welche Kunden haben ihre Lieferung noch nicht freigegeben?“ Waka sieht für Sie nach. Bevor es Daten ändert, bittet es um Ihre Freigabe.

**Marke.** „Nimm unser Grün.“ Waka verwendet Ihr [Markenkit](personalization-and-brand-kit.md) auch für die Anmeldeseite.

**Nachrichten.** Lassen Sie sich etwa bei einer Lieferfreigabe im ursprünglichen Chat informieren. Löschen Sie die Automatisierung, um Nachrichten zu stoppen. Die Website bleibt aktiv.

**Wiederherstellen.** Wählen Sie in Docs unter **Versionsverlauf** eine Version und **Diese Version wiederherstellen** oder fragen Sie Waka. Die Daten bleiben erhalten. Das dauert bis zu zwei Minuten.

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
