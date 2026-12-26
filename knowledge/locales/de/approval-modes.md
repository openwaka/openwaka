---
id: approval-modes
title: Freigabemodi
summary: Ein Admin legt fest, wann Waka vor Änderungen in verbundenen Konten fragt: Standard, Autonom, Streng oder Manuell. Was die Modi bedeuten und was immer eine Freigabe braucht.
source: 8a33b7b47cc0
---

## Überblick

Der Freigabemodus ist eine Einstellung für das ganze Team. Er legt fest, wann Waka fragt, bevor es in einem verbundenen Konto handelt, etwa in einem Postfach, einem Kalender oder einem CRM. Er gilt für alle Tools, die niemand einzeln eingestellt hat, in bestehenden und in später verbundenen Konten.

| Modus | Läuft direkt | Fragt vorher |
| --- | --- | --- |
| **Standard** | Änderungen wie das Aktualisieren eines Datensatzes oder das Speichern eines Entwurfs | Senden, Einladen, Teilen, Veröffentlichen und Löschen |
| **Autonom** | Dieselben Änderungen sowie gewöhnliche Nachrichten und Einladungen an wenige Personen | Alles unter „Was immer eine Freigabe braucht“ weiter unten |
| **Streng** | Speichern eines Nachrichtenentwurfs | Jede andere Änderung |
| **Manuell** | Nichts | Jede Änderung, auch Entwürfe |

Lesen funktioniert in jedem Modus gleich. Ein Team, das nie einen Modus gewählt hat, nutzt Standard.

**Was immer eine Freigabe braucht.** Sofern niemand das Tool auf Auto gesetzt hat, fragt Waka in jedem Modus, bevor es etwas löscht, veröffentlicht, Dateien oder Zugriff teilt, eine Zahlung anfordert, einzieht oder erstattet, etwas kauft, eine Rechnung sendet, einen Steuerbeleg ausstellt, eine Kampagne versendet, einen ganzen Kanal erwähnt oder an 10 oder mehr Personen schreibt. Waka fragt auch, wenn es nicht sieht, wer eine Nachricht erhält: bei einem gespeicherten Entwurf, einer Antwort an alle, einer Kontaktliste, einer Gruppe oder einem Team oder bei einem geänderten Termin, dessen Gäste benachrichtigt, aber nicht genannt werden. Dasselbe gilt, wenn es nicht erkennt, welche Art von Nachricht ein Tool sendet.

## Verfügbarkeit und Voraussetzungen

Alle Mitglieder sehen den aktuellen Modus. Nur Admins können ihn ändern.

## Verwendung

- Öffnen Sie **Mitglieder**, dann **Einstellungen**, und wählen Sie einen **Freigabemodus**.
- Oder bitten Sie Waka im Chat: „Stell unser Team auf manuelle Freigabe um.“ Waka zeigt den bisherigen und den neuen Modus und ändert ihn nach Ihrer Freigabe.
- Jedes Mitglied kann fragen: „Welchen Freigabemodus nutzen wir?“
- Für eine Ausnahme öffnen Sie ein Konto unter Integrationen und setzen ein Tool unter **Tools** auf Auto, Fragen oder Aus. Siehe [verbundene Konten](connected-accounts.md).
- Um eine Aktion vorab zu prüfen, sagen Sie „Lass mich das zuerst freigeben“. Waka fragt dann in jedem Modus, auch bei einem Tool auf Auto.
- Mit **Standard** arbeitet Waka wieder wie zuvor.

Der neue Modus gilt ab der nächsten Anfrage.

## Grenzen

- Einzeln auf Auto, Fragen oder Aus gesetzte Tools behalten diese Einstellung in jedem Modus. Das gilt auch für Tools, die mit **Dieses Tool immer genehmigen** eingestellt wurden.
- Im Modus Manuell bieten Freigabekarten **Dieses Tool immer genehmigen** nicht mehr an. Kontoverwalter können ein Tool weiterhin unter **Tools** auf Auto setzen.
- [Automatisierungen](scheduled-tasks.md) können nicht nachfragen und führen daher nur aus, was keine Freigabe braucht. Im Modus Autonom dürfen sie nicht mehr senden als im Modus Standard. Im Modus Manuell können sie nur mit Tools auf Auto etwas ändern. Im Modus Streng kann eine geplante Automatisierung auch die [auf ihrer Karte freigegebenen Änderungen](automation-approvals.md) ausführen.
- Im Modus Standard erstellte Automatisierungen haben keine Freigabe für Änderungen, die dort keine brauchten. Nach einem Wechsel zu Streng oder Manuell überspringen sie diese Schritte, bis jemand das Tool auf Auto setzt. Im Modus Streng können Sie eine geplante Automatisierung auch im Chat bearbeiten und die Schritte freigeben.
- Arbeitet Waka selbstständig an einem [Ziel](slack-goals.md) oder für jemanden, den Sie zu einem Web-Ziel hinzugefügt haben, gilt Autonom wie Standard: Waka fragt weiter vor jeder Nachricht.
- Der Modus gilt nur für verbundene Konten. Für Slack-Nachrichten, Docs, Websites, Anzeigen, Social Media, [eigene Integrationen](custom-integrations.md) und kostenpflichtige Daten gelten weiter [eigene Freigaben](approvals.md).
- Mehrere Aktionen auf einer Karte, externe Kanäle und die erste Nutzung eines persönlichen Kontos in einem Slack-Thread brauchen weiterhin eine Freigabe, auch im Modus Autonom.
- Waka zählt die Empfänger, die es sehen kann. Eine Gruppen-E-Mail-Adresse oder ein Gruppenchat zählt als ein Empfänger.

## Häufige Irrtümer

- „Im Modus Autonom fragt Waka nie.“ Vor den oben genannten Aktionen fragt Waka weiterhin.
- „Manuell setzt meine Tools auf Auto außer Kraft.“ Einzelne Einstellungen bleiben. Setzen Sie ein Tool auf den Standard zurück, damit es dem Modus folgt.
- „Mitglieder wählen ihren eigenen Modus.“ Es gibt einen Modus für das Team, und nur Admins ändern ihn.
