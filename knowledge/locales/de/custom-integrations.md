---
id: custom-integrations
title: Eigene REST-APIs
summary: Verbinden Sie einen Team- oder persönlichen Dienst über seine öffentliche HTTPS-Adresse, geben Sie Zugangsdaten vertraulich ein und legen Sie fest, welche Anfragen eine Freigabe brauchen.
checked: 2026-12-31
---

## Überblick

Ein Admin kann einen Dienst außerhalb des Katalogs fürs Team anbinden, etwa die Bestellverwaltung, sodass Mitglieder Bestellungen mit dem Teamzugang abrufen oder ändern lassen können. Wenn unter **Mitglieder → Einstellungen** die Option **Mitglieder dürfen persönliche MCP-Server und REST-APIs hinzufügen** eingeschaltet ist (bei neuen Teams standardmäßig an; für bestehende Teams kann ein Admin sie einschalten), kann jedes Mitglied zusätzlich eigene persönliche REST-APIs für seine Einzelchats und persönlichen geplanten Automatisierungen an seinen Direktchat verbinden.

## Verfügbarkeit und Voraussetzungen

Öffnen Sie **Integrationen → Eigene**. Admins können Team-APIs hinzufügen, ändern oder löschen; solange die Teameinstellung eingeschaltet ist, kann jedes Mitglied seine eigenen persönlichen (**Nur ich**) APIs hinzufügen, ändern oder löschen. Teammitglieder und Admins können Ihre persönlichen APIs, deren Namen, Adressen oder Zugangsdaten nicht sehen. Schaltet ein Admin die Option aus, werden vorhandene persönliche APIs sofort pausiert, während ihre Einstellungen erhalten bleiben, damit Sie sie ansehen oder löschen können. Fragen Sie den Anbieter nach der öffentlichen HTTPS-Basisadresse, den nötigen Methoden und Zugangsdaten mit möglichst wenigen Rechten. Halten Sie Zugangsdaten aus Namen, Adressen, Dokumentationslinks und Chats heraus.

## Verwendung

1. Wählen Sie **Eigene hinzufügen → API**. Admins können **Team** oder **Nur ich** wählen; andere Mitglieder fügen APIs für **Nur ich** hinzu. Geben Sie einen eindeutigen Namen (in Ihrer persönlichen oder der Team-Liste) und die Basisadresse ohne Parameter oder Fragment an. Wählen Sie mindestens eine Methode und geben Sie ein Bearer-Token oder einen API-Schlüssel samt Header-Namen ein. Ein Link zur Dokumentation ist optional. In der Plugin-Vorschau finden Admins diese Option unter **Plugins → Plugin hinzufügen**.
2. Alternativ können Sie Setall im Chat bitten, die API hinzuzufügen (Admins fügen Team-APIs in internen Chats hinzu; jedes Mitglied kann bei aktivierter Einstellung eine persönliche API im Einzelchat hinzufügen). So sind auch Benutzername und Passwort, Schlüssel als URL-Parameter oder HMAC-Signaturen möglich. Öffnen Sie den Einmallink innerhalb von 24 Stunden. Melden Sie sich an und prüfen Sie Adresse und Methoden vor der Eingabe. Danach macht Setall in dem Chat weiter, in dem Sie gefragt haben. Eine Team-API darf nur die erstellende Person mit aktueller Mitgliedschaft oder ein Teamadmin abschließen; eine persönliche API nur die jeweilige Person selbst. Nach Ablauf lassen sich die Daten auch unter **Einstellungen → API bearbeiten** eintragen.
3. Unter **Tools** steht DELETE anfangs auf Fragen, alle anderen Methoden auf Auto. Gewünschte Änderungen laufen direkt. Sofern Sie nicht selbst Auto wählen, [fragt Setall](approval-modes.md) weiterhin bei Zahlungen, bei Wirkung außerhalb des Unternehmens, wenn etwas endgültig verloren geht und wenn die Anfrage nicht zeigt, was sie tut. Stellen Sie auf Fragen, um jedes Mal gefragt zu werden. Ausgeschaltete Methoden sind überall gesperrt. Das Zurücksetzen entfernt alle Ausnahmen. Admins verwalten Team-API-Rechte, Eigentümer ihre persönlichen APIs.
4. Lassen Sie die Zugangsdaten in den Einstellungen leer, um sie zu behalten. Bei geändertem Ziel oder anderer Anmeldung sind neue Daten erforderlich. Deaktivieren behält die Einstellungen. Admins können eine Team-API auch [im Chat](change-settings-in-chat.md) umbenennen, ein- oder ausschalten. Löschen entfernt Konfiguration, Zugangsdaten und Rechte endgültig.

Admins können im Chat die externe Nutzung einer Team-API erlauben oder sperren. Prüfe die Verbindung, da Externe Ergebnisse sehen könnten. Für jede Methode stehen Nachfragen, Automatisch, Aus und Standard zur Wahl.

## Grenzen

Automatisierungen dürfen mit GET lesen. Eine andere Methode nutzen sie nur, wenn die verwaltende Person sie auf Auto stellt. Persönliche REST-APIs funktionieren nur in Ihren Einzelchats und persönlichen geplanten Automatisierungen an Ihren Direktchat — nie in geteilten Kanälen, externen Kanälen, Zielen, ereignisgesteuerten Automatisierungen oder Live-Daten von Docs/Websites. Externe Slack-Connect-Kanäle und [Teams-Chats](channel-teams.md) haben auf Team-APIs zunächst keinen Zugriff. Auch nach Freischaltung durch einen Admin brauchen Schreibvorgänge dort eine Freigabe. Nur öffentliche Adressen ohne Weiterleitung sind möglich.

## Häufige Irrtümer

Speichern prüft die Zugangsdaten nicht. Prüfen Sie bei Fehlern Adresse und Rechte beim Anbieter. Jede erlaubte Methode gilt für alle Pfade unter der Basisadresse. Wählen Sie diese möglichst eng.
