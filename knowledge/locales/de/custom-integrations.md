---
id: custom-integrations
title: Eigene REST-APIs
summary: Verbinden Sie einen Teamdienst über seine öffentliche HTTPS-Adresse, geben Sie Zugangsdaten vertraulich ein und legen Sie fest, welche Anfragen eine Freigabe brauchen.
source: b71ff6d68767
---

## Überblick

Ein Admin kann einen Dienst außerhalb des Katalogs anbinden, etwa die Bestellverwaltung. Mitglieder können Waka dann mit demselben Teamzugang Bestellungen abrufen oder ändern lassen.

## Verfügbarkeit und Voraussetzungen

Öffnen Sie **Integrationen → Eigene**. Nur Admins können APIs hinzufügen, ändern oder löschen. Fragen Sie den Anbieter nach der öffentlichen HTTPS-Basisadresse, den nötigen Methoden und Zugangsdaten mit möglichst wenigen Rechten. Halten Sie Zugangsdaten aus Namen, Adressen, Dokumentationslinks und Chats heraus.

## Verwendung

1. Wählen Sie **Eigene hinzufügen → API**. Geben Sie einen eindeutigen Namen und die Basisadresse ohne Parameter oder Fragment an. Wählen Sie mindestens eine Methode und geben Sie ein Bearer-Token oder einen API-Schlüssel samt Header-Namen ein. Ein Link zur Dokumentation ist optional.
2. Alternativ können Sie Waka in einem internen Chat bitten, die API hinzuzufügen. So sind auch Benutzername und Passwort, Schlüssel als URL-Parameter oder HMAC-Signaturen möglich. Öffnen Sie den Einmallink innerhalb von 24 Stunden. Melden Sie sich an und prüfen Sie Adresse und Methoden vor der Eingabe. Danach macht Waka in dem Chat weiter, in dem Sie gefragt haben. Nur die erstellende Person mit aktueller Mitgliedschaft oder ein Teamadmin darf den Vorgang abschließen. Nach Ablauf kann ein Admin die Daten unter **Einstellungen → API bearbeiten** eintragen.
3. Unter **Tools** steht DELETE anfangs auf Fragen, alle anderen Methoden auf Auto. Gewünschte Änderungen laufen direkt. Sofern Sie nicht selbst Auto wählen, [fragt Waka](approval-modes.md) weiterhin bei Zahlungen, bei Wirkung außerhalb des Unternehmens, wenn etwas endgültig verloren geht und wenn die Anfrage nicht zeigt, was sie tut. Stellen Sie auf Fragen, um jedes Mal gefragt zu werden. Ausgeschaltete Methoden sind überall gesperrt. Das Zurücksetzen entfernt alle Ausnahmen.
4. Lassen Sie die Zugangsdaten in den Einstellungen leer, um sie zu behalten. Bei geändertem Ziel oder anderer Anmeldung sind neue Daten erforderlich. Deaktivieren behält die Einstellungen. Admins können eine API auch [im Chat](change-settings-in-chat.md) umbenennen, ein- oder ausschalten. Löschen entfernt Konfiguration, Zugangsdaten und Rechte endgültig.

Admins können im Chat die externe Nutzung erlauben oder sperren. Prüfe die Verbindung, da Externe Ergebnisse sehen könnten. Für jede Methode stehen Nachfragen, Automatisch, Aus und Standard zur Wahl.

## Grenzen

Automatisierungen dürfen mit GET lesen. Eine andere Methode nutzen sie nur, wenn ein Admin sie auf Auto stellt. Externe Slack-Connect-Kanäle und [Teams-Chats](channel-teams.md) haben zunächst keinen Zugriff. Auch nach Freischaltung durch einen Admin brauchen Schreibvorgänge dort eine Freigabe. Nur öffentliche Adressen ohne Weiterleitung sind möglich.

## Häufige Irrtümer

Speichern prüft die Zugangsdaten nicht. Prüfen Sie bei Fehlern Adresse und Rechte beim Anbieter. Jede erlaubte Methode gilt für alle Pfade unter der Basisadresse. Wählen Sie diese möglichst eng.
