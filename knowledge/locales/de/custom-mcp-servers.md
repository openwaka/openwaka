---
id: custom-mcp-servers
title: Eigene MCP-Server
summary: Team-Admins können auf der Seite Integrationen Remote-MCP-Server hinzufügen, und ihre Tools stehen allen im Team zur Verfügung.
---

## Überblick

Ein MCP-Server bietet Tools für KI-Assistenten an. Fügt ein Admin einen Server hinzu, können die Mitglieder dessen Tools in unterstützten Chats nutzen. In Microsoft Teams funktionieren sie in privaten Chats und verifizierten internen Räumen.

## Verfügbarkeit und Voraussetzungen

Eigene MCP-Server finden Sie auf dem Tab Eigene der Seite Integrationen in der Web-Konsole. Sie hängen nicht vom Integrationskatalog ab, der für verbundene Dienste genutzt wird.

- Admins können Server hinzufügen, bearbeiten, ein- oder ausschalten, autorisieren und löschen. Nur Admins können neue Einstellungen testen, bevor sie sie speichern. Gespeicherte Server können sie auch [im Chat](change-settings-in-chat.md) testen, umbenennen, ein- oder ausschalten.
- Mitglieder sehen die Liste der Server und die Tools jedes Servers und können die Verbindung eines gespeicherten Servers testen. Mitglieder sehen nur die Adresse des Servers ohne seinen vollständigen Pfad und nie seine Zugangsdaten.

## Verwendung

1. Wählen Sie als Admin **Eigene hinzufügen → MCP-Server**. Geben Sie einen Namen (1 bis 40 Zeichen, im Team eindeutig) und die Adresse des Servers ein, die mit https:// beginnen muss.
2. Wählen Sie, wie sich Setall beim Server anmeldet: Keine, ein Bearer-Token, benutzerdefinierte Header (bis zu 10, zum Beispiel ein API-Schlüssel-Header) oder OAuth.
3. Nutzen Sie Verbindung testen. Dabei wird eine Verbindung zum Server hergestellt und seine Tools werden aufgelistet.
4. Öffnen Sie bei einem OAuth-Server den Server und wählen Sie Autorisieren, dann geben Sie den Zugriff im Fenster, das sich öffnet, frei. Nutzen Sie später bei Bedarf Erneut autorisieren. Funktioniert die Anmeldung nicht mehr, erhalten Admins eine E-Mail mit dem Link des Servers, und Setall nennt diesen Link im Chat, wenn Sie den Server brauchen. Sie können verschiedene Server in getrennten Tabs autorisieren. Für denselben Server gilt das neueste Fenster. Starten Sie bei einer Adressänderung erneut. Ohne gültige Autorisierung zählt ein gespeicherter Server nicht als verbunden.
5. Bitten Sie Setall im Chat in einfachen Worten um die Aufgabe. Er sucht das passende Tool auf dem Server und nutzt es.

Ein ausgeschalteter Server behält seine Einstellungen, aber Setall nutzt ihn nicht, bis er wieder eingeschaltet wird. Sind für das Team externe Berechtigungen aktiviert, sind eigene MCP-Server in externen Kanälen standardmäßig aus; ein Admin kann in den Servereinstellungen **In externen Kanälen erlauben** einschalten, und freigegebene Server zeigen das Abzeichen **External**.

Öffnen Sie einen Server, um seine Tools zu sehen. Ansehen können sie alle. Ein Admin wählt dort oder im Chat für jedes Tool:

- **Auto**: Setall nutzt das Tool, wenn Sie darum bitten oder wenn ein nicht-destruktiver Aufruf als rein lesend ohne Außenwirkung gilt, und fragt sonst vorher.
- **Fragen**: Setall fragt jedes Mal, sogar vor dem Lesen.
- **Aus**: Niemand kann das Tool nutzen.

„Standard wiederherstellen“ entfernt diese Einstellungen, und die Regeln unten gelten wieder. Antwortet der Server nicht, erscheinen nur Tools mit gespeicherter Einstellung, und sie lassen sich nur zurücksetzen.

Admins können im Chat die externe Nutzung erlauben oder sperren. Prüfe die Verbindung, da Externe Ergebnisse sehen könnten.

## Grenzen

- Als schreibgeschützt markierte Tools laufen direkt. Bei als destruktiv markierten Tools fragt Setall immer. Bei allen anderen prüft Setall in Ihren Chats und bei Zielprüfungen, ob Sie darum gebeten haben (oder ob der Aufruf rein lesend ist), wer betroffen ist und ob etwas endgültig verloren geht. Im Zweifel [fragt Setall zuerst](approval-modes.md). Automatisierungen können nur die schreibgeschützten Tools nutzen und solche, die ein Admin auf Auto gesetzt hat. In externen Kanälen fragt Setall vor allem außer dem Lesen, auch bei Auto.
- [Live-Daten](sites.md) auf einer Seite werden nicht mehr aktualisiert, wenn ein Admin das Tool auf Fragen oder Aus setzt.
- Alle Mitglieder nutzen einen Server mit denselben Zugangsdaten, die der Admin eingegeben oder autorisiert hat. Auf einem eigenen MCP-Server gibt es keine Konten pro Mitglied. In autorisierten [Slack-Connect-Kanälen](channel-slack.md) und externen [Teams-Chats](channel-teams.md) stehen nur aktivierte Server zur Verfügung, die ein Admin als **External** markiert hat.
- Die Adresse muss sicher (https) und öffentlich sein. Private Adressen und Adressen im lokalen Netzwerk werden abgelehnt, und Weiterleitungen werden nicht verfolgt.
- Server, die eine von Hand in ihrer Entwicklerkonsole registrierte App brauchen, werden für OAuth nicht unterstützt.
- Zugangsdaten lassen sich nach dem Speichern nicht mehr ansehen. Das Bearbeiten der Anmeldung ersetzt sie. Wenn Sie den Server auf einen anderen Host umstellen, müssen Sie sie erneut eingeben, und wenn Sie die Adresse eines OAuth-Servers ändern, müssen Sie ihn erneut autorisieren.
- Ein Test listet bis zu 500 Tools auf und gibt nach 15 Sekunden auf.
- Fällt ein Server während einer Anfrage aus, schlägt dieser Tool-Aufruf fehl, und Setall sagt es Ihnen. Den Server kennzeichnet er nicht als defekt.

## Häufige Irrtümer

- „Jedes Mitglied kann einen eigenen MCP-Server hinzufügen.“ Nur Admins können das.
- „Ein eigener MCP-Server erscheint unter den verbundenen Diensten.“ Er steht unter Eigene, und seine Tools werden vom ganzen Team gemeinsam genutzt.
- „Die Kennzeichnung als schreibgeschützt hat immer Vorrang.“ Wenn der Server das Tool auch als destruktiv kennzeichnet, fragt Setall. Ein Admin kann außerdem jedes Tool auf Fragen oder Aus setzen.
