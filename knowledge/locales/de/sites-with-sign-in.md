---
id: sites-with-sign-in
title: Websites mit Anmeldung
summary: Bitten Sie um eine Website, auf der sich Team oder Kunden per E-Mail anmelden und Daten eingeben. Erfahren Sie, wer was sieht und wie Sie sie ändern, wiederherstellen oder löschen.
---

## Überblick

Bitten Sie Waka im Chat um ein Kundenportal, ein Antragsformular oder eine Bestellliste für Lieferanten. Waka veröffentlicht die Website und schickt den Link. Eingaben bleiben bei Änderungen erhalten.

Die Website steht mit der Kennzeichnung **Website** auf der Seite Docs und hat eine eigene Webadresse. Die Anmeldung erscheint in der Sprache der Website. Ist diese unbekannt oder wird sie nicht unterstützt, gilt die Browsersprache.

Für reine Anzeigen aus verbundenen Konten wählen Sie eine [Website mit Live-Daten](sites.md).

## Verfügbarkeit und Voraussetzungen

- Je nach Installation erhalten alle Teams oder Teams im Team-Tarif automatisch Zugriff. Prüfen Sie die [Abrechnung](credits-and-billing.md) oder fragen Sie den Betreiber nach Tarif und Website-Limit. Nur der Chat kostet Credits. Hosting und Datenbank sind enthalten.
- Erstellen und ändern Sie Websites im Direktchat oder in internen Teamräumen. In Automatisierungen und Räumen mit Gästen geht das nicht.
- Wer die Website erstellt hat und die Team-Admins können sie ändern, wiederherstellen, teilen oder löschen und ihre Kunden und Daten im Chat verwalten.

## Verwendung

**Website anfordern.** „Kunden sollen Projekte sehen, Lieferungen freigeben und kommentieren. Studio A ist ana@studio-a.example.“ Nennen Sie Nutzer, Ansichten und Eingaben. Prüfen Sie Titel, Kunden und Benachrichtigungschat auf der Karte. Erst Ihre Freigabe veröffentlicht die Website.

**Anmelden.** Wenn Sie mit bestätigter E-Mail-Adresse bei Waka angemeldet sind und Zugriff haben, gelangen Sie über den Standardlink im Webchat direkt auf die Website. Die Anmeldung gilt für jede Website einzeln. Ältere Websites müssen dafür einmal neu veröffentlicht werden. Falls ein Code nötig ist, verwenden Sie Ihre Waka-Adresse. Kunden erhalten den Code weiterhin an die eingeladene E-Mail-Adresse und brauchen kein Waka-Konto.

**Zugriff.** Berechtigte Teammitglieder sehen und ändern alle Daten. Kunden sehen und ändern nur Daten ihres Kundenkontos, das mehrere Personen teilen können.

**Kunden hinzufügen oder entfernen.** „Gib leo@studio-b.example Zugriff für Studio B.“ „Entferne Ana aus dem Kundenportal.“ Waka bittet um Ihre Freigabe. Wer entfernt wird, verliert den Zugriff sofort, auch während einer laufenden Anmeldung. Steht eine E-Mail-Adresse nicht auf der Kundenliste, sagt Waka Ihnen das.

**Teammitglieder auswählen.** Mit **Teilen** auf der Seite Docs öffnen Sie die Website für das ganze Team oder für einzelne Personen. Wer das Team verlässt, verliert den Zugriff.

**Live-Daten.** Nennen Sie Konto und Felder, etwa „Zeige jedem Kunden seine Ausgaben der letzten 7 Tage“. Waka testet den Abruf. Prüfen Sie Konto, Felder und Zuordnung auf der Karte. Kunden sehen nur eigene Zeilen, das Team alle. Bei Fehlern bleibt der letzte Stand sichtbar, bei Trennung erscheint ein Hinweis. Wählen Sie pro Tabelle einen Bereich mit Datenzeilen und Überschriften in Zeile eins. Jede angezeigte oder zur Zuordnung genutzte Spalte braucht einen eindeutigen Textnamen ohne Punkt.

**Eigene Domain.** Wählen Sie **Teilen** → **Eigene Domain** oder fragen Sie Waka im Chat. Tragen Sie die DNS-Einträge beim Anbieter ein und wählen Sie binnen zwei Stunden **Erneut prüfen** oder bitten Sie Waka darum. Zertifikat und Anmeldung folgen automatisch. Die Standardadresse bleibt beim Entfernen gültig. Das Team hat 20 Domains für Docs und Websites zusammen.

**Ändern.** „Ergänze ein Fälligkeitsdatum.“ Nur Ersteller und Admins sehen die Vorschau mit eigener Adresse und Datenbank. Alle anderen nutzen weiter die Live-Version. Veröffentlichen oder verwerfen Sie die Vorschau in Docs oder im Chat. Auch direktes Veröffentlichen ist möglich. Gespeicherte Daten bleiben erhalten. Für eine Umbenennung prüfen Sie beide Namen auf der Freigabekarte. Der neue Name gilt erst nach Veröffentlichung.

**Daten im Chat nutzen.** „Welche Kunden haben ihre Lieferung noch nicht freigegeben?“ Waka sieht für Sie nach. Bevor es Daten ändert, bittet es um Ihre Freigabe.

**Marke.** „Nimm unser Grün.“ Das Waka-Design folgt Ihrem [Markenkit](personalization-and-brand-kit.md), auch bei der Anmeldung.

**Nachrichten.** Bitten Sie Waka etwa um eine Nachricht im ursprünglichen Chat, wenn ein Kunde eine Lieferung freigibt. Löschen Sie die Automatisierung, um Nachrichten abzustellen. Die Website läuft weiter.

**Wiederherstellen.** Wählen Sie in Docs unter **Versionsverlauf** die Version und **Diese Version wiederherstellen** oder bitten Sie Waka darum. Das dauert bis zu zwei Minuten. Die Daten bleiben aktuell.

**Löschen.** Beim Löschen werden die Website, alle Versionen und alle eingegebenen Daten entfernt. Das ist endgültig.

## Grenzen

- Alle müssen sich anmelden, auch über eine eigene Domain. Für diese Websites gibt es keinen öffentlichen Link.
- Sie lassen sich nicht als PDF oder HTML herunterladen.
- Live-Daten aus verbundenen Konten sind auf der Website schreibgeschützt; Besucher können das verbundene Konto dort nicht ändern.
- Eine neue Vorschau ersetzt die alte. Veröffentlichen oder Wiederherstellen entfernt die Vorschau. Bei Fehlern bleibt die letzte Version online.
- Frühere Versionen lassen sich nicht öffnen. Unter der Adresse läuft immer die neueste.
- Ein Teammitglied ohne bestätigte E-Mail-Adresse in Waka kann sich nicht anmelden.

## Häufige Irrtümer

- „Kunden brauchen ein Waka-Konto.“ Nein. Es genügt die E-Mail-Adresse, die Sie Waka genannt haben.
- „Eine alte Version bringt alte Daten zurück.“ Nein. Geänderte oder entfernte Daten bleiben so.
- „Eine Änderung der Website löscht die Eingaben.“ Nein. Das geschieht nur, wenn Sie die Website löschen.
- „Kunden füge ich unter Teilen hinzu.“ Teilen ist für Teammitglieder. Bitten Sie Waka im Chat, einen Kunden hinzuzufügen oder zu entfernen.
