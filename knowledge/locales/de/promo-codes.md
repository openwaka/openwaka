---
id: promo-codes
title: Gutscheincodes
summary: So nutzen Team-Admins einen Gutscheincode beim Start von Team oder auf der Seite Abrechnung, was ein Rabatt ändert und warum ein Code abgelehnt werden kann.
source: 02c082c9b945
---

## Überblick

Ein Gutscheincode senkt den Preis des Team-Tarifs Ihres Teams. Je nach Code gilt der Rabatt einmal, einige Monate lang oder so lange der Tarif läuft. Er ändert nur den Preis: Das monatliche Guthaben des Tarifs bleibt gleich.

## Verfügbarkeit und Voraussetzungen

- Gutscheincodes brauchen eine aktivierte Abrechnung und eingerichtete Online-Zahlungen (Stripe). Beim gehosteten Dienst auf openwaka.com sind sie verfügbar.
- Nur Team-Admins können einen Code eingeben. Mitglieder sehen das Feld nicht.
- Die Codes stammen von der Person, die die Installation betreibt. Waka prüft jeden Code bei Stripe.
- Auf der Seite Abrechnung braucht das Team einen aktiven Team-Tarif ohne bestehenden Rabatt.

## Verwendung

- Beim Start von Team: Wählen Sie in der Abrechnung die Tarifgröße und gehen Sie weiter zur Zahlungsseite von Stripe. Dort gibt es ein Feld für den Gutscheincode.
- In einem Team, das bereits den Team-Tarif hat: Wählen Sie auf der Seite Abrechnung auf der Tarifkarte Gutscheincode hinzufügen, geben Sie den Code ein und wählen Sie Einlösen. Groß- und Kleinschreibung spielen keine Rolle. Der Rabatt gilt ab der nächsten Rechnung; jetzt wird nichts berechnet oder erstattet.
- Nach dem Einlösen zeigt die Tarifkarte den Code, den Rabatt und wie lange er gilt, zum Beispiel bis zu einem Datum oder nur auf der nächsten Rechnung.

## Grenzen

- Ein Tarif hat jeweils nur einen Rabatt. Ein Code ersetzt keinen Rabatt, den der Tarif schon hat.
- Solange eine Tarifänderung oder Kündigung aussteht, lässt sich in der Abrechnung kein Code einlösen.
- Ein Code kann auf Erstkäufe, bestimmte Tarifgrößen, einen Mindestpreis, eine Währung, ein Enddatum, eine Anzahl von Einlösungen oder ein einzelnes Team beschränkt sein. Die Abrechnung sagt Ihnen, wenn ein Code ungültig ist oder nicht für den Tarif gilt. Codes für Erstkäufe funktionieren nur auf der Zahlungsseite von Stripe beim Start von Team.
- Jedes Team kann 10 Codes pro Stunde ausprobieren.
- Wechselt das Team in einen kleineren Tarif, wird der Rabatt möglicherweise nicht übernommen.

## Häufige Irrtümer

- „Ein Gutscheincode bringt zusätzliches Guthaben.“ Nein. Er senkt den Preis des Tarifs; das monatliche Guthaben bleibt gleich.
- „Mitglieder können einen Gutscheincode eingeben.“ Nur Admins können das.
- „Ein in der Abrechnung eingelöster Code senkt die Zahlung für diesen Monat.“ Nein. Er gilt ab der nächsten Rechnung.
