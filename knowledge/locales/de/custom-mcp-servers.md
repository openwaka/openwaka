---
id: custom-mcp-servers
title: Eigene MCP-Server
summary: Team-Admins können gemeinsame MCP-Server für das ganze Team hinzufügen, und Mitglieder können eigene persönliche MCP-Server für Direktchats hinzufügen, wenn dies erlaubt ist.
checked: 2026-12-31
---

## Überblick

Ein MCP-Server bietet Tools für KI-Assistenten an. Fügt ein Admin einen Team-Server hinzu, können alle im Team dessen Tools in unterstützten Chats nutzen (in Microsoft Teams in privaten Chats und verifizierten internen Räumen). Wenn unter **Mitglieder → Einstellungen** die Option **Mitglieder dürfen persönliche MCP-Server und REST-APIs hinzufügen** eingeschaltet ist (bei neuen Teams standardmäßig an; für bestehende Teams kann ein Admin sie einschalten), kann jedes Mitglied zusätzlich eigene persönliche MCP-Server hinzufügen, die nur es selbst sieht und in Einzelchats sowie in persönlichen geplanten Automatisierungen an seinen eigenen Direktchat nutzen kann.

## Verfügbarkeit und Voraussetzungen

Eigene MCP-Server finden Sie auf dem Tab Eigene der Seite Integrationen in der Web-Konsole. Sie hängen nicht vom Integrationskatalog ab, der für verbundene Dienste genutzt wird.

- **Team-Server**: Admins können sie hinzufügen, bearbeiten, ein- oder ausschalten, autorisieren und löschen sowie neue Einstellungen vor dem Speichern testen. Gespeicherte Team-Server können sie auch [im Chat](change-settings-in-chat.md) testen, umbenennen, ein- oder ausschalten. Andere Mitglieder sehen Team-Server und ihre Tools und können die Verbindung testen, sehen aber nur die Adresse ohne vollständigen Pfad und nie Zugangsdaten.
- **Persönliche Server (Nur ich)**: Solange **Mitglieder dürfen persönliche MCP-Server und REST-APIs hinzufügen** eingeschaltet ist, kann jedes Mitglied eigene persönliche Server hinzufügen, bearbeiten, autorisieren, ein- oder ausschalten, testen und löschen. Teammitglieder und Admins können Ihre persönlichen Server, deren Namen, Adressen oder Zugangsdaten nicht sehen. Schaltet ein Admin die Option aus, werden vorhandene persönliche Server sofort pausiert, während ihre Einstellungen erhalten bleiben, sodass Sie sie weiter ansehen oder löschen können.

## Verwendung

Bei aktiver Plugin-Vorschau sehen Sie den Dienststatus auf der Plugin-Seite. Ist der Name durch ein Plugin belegt, wählen Sie einen anderen. Bei **Einrichtung erforderlich** kann ein Admin das Plugin aktualisieren oder neu installieren. Admins prüfen die Domain und wählen **Jetzt anmelden**. Melden Sie sich beim Dienst an oder geben Sie ein Token oder einen API-Schlüssel ein. Falls eine App nötig ist, registrieren Sie die angezeigte Weiterleitungs-URL und geben Sie Client ID und Client Secret ein. Unter **Werkzeuge auswählen** geben Sie Werkzeuge für das Team frei. Das gesamte Team nutzt dieses Konto. Neue Werkzeuge und externer Zugriff sind zunächst ausgeschaltet. **Neu** kennzeichnet Werkzeuge, die seit dem letzten Speichern der Liste hinzugekommen sind. Die Gruppen beruhen auf Angaben des Dienstes. Auch Lesezugriffe können Geld kosten. Mit **Fragen** bestätigen Sie jede Zahlung, Erstattung oder Löschung. Nach dem Speichern sehen Sie, wer Zugriff hat. Eine Beispielfrage öffnet einen Entwurf im Chat. Sie senden ihn selbst. Prüfen Sie vor der Installation die Domain jedes Dienstes. Die Installation meldet Sie nicht an. Bei der Nutzung sendet Setall die für die Aktion nötigen Daten an die angegebene Domain. Neue Dienste sind für externe Kanäle zunächst gesperrt.

Bei einem Plugin-Dienst auf `mcp.box.com` suchen Sie als Box-Admin in der Verwaltungskonsole unter **Integrations** nach Box MCP server. Wählen Sie **Configure** und unter **Additional Configuration** die Option **+ Add Integration Credentials**. Geben Sie der App einen Namen, speichern Sie ihn und klappen Sie den neuen Eintrag auf. Tragen Sie die Weiterleitungs-URL aus Setall als Redirect URI ein. Wählen Sie die benötigten Rechte und geben Sie die erzeugte Client ID und das Client Secret in Setall ein.

Bei Plugin-Diensten können Sie unter „Werkzeuge auswählen“ nach Name oder Beschreibung suchen. Sammeländerungen gelten nur für Treffer. Zurücksetzen stellt sie auf „Aus“. Leeren des Suchfelds behält die Änderungen bei. Prüfen Sie vor dem Speichern die Gesamtzahl. Wenn kein Tool aktiv bleibt, bestätigen Sie das Deaktivieren des Dienstes. Sie bleiben angemeldet.

Prüfen Sie vor der Deinstallation die Fähigkeiten und mitgelieferten Verbindungen. Auch deren gespeicherte Anmeldedaten werden entfernt. Separat verbundene Konten bleiben erhalten. Aufgaben und Ziele laufen weiter, können aber andere Ergebnisse liefern. Sie lassen sich vor und nach der Deinstallation öffnen. Die Suche nach Namen erfasst weder private Aufgaben anderer noch jede indirekte Nutzung.

1. Wählen Sie **Eigene hinzufügen → MCP-Server**. Admins können **Team** oder **Nur ich** wählen; andere Mitglieder fügen Server für **Nur ich** hinzu. Geben Sie einen Namen (1 bis 40 Zeichen, eindeutig in Ihrer persönlichen oder der Team-Liste) und die Adresse des Servers ein, die mit https:// beginnen muss. In der Plugin-Vorschau finden Admins diese Option unter **Plugins → Plugin hinzufügen**.
2. Wählen Sie, wie sich Setall beim Server anmeldet: Keine, ein Bearer-Token, benutzerdefinierte Header (bis zu 10, zum Beispiel ein API-Schlüssel-Header) oder OAuth.
3. Nutzen Sie Verbindung testen. Dabei wird eine Verbindung zum Server hergestellt und seine Tools werden aufgelistet.
4. Öffnen Sie bei einem OAuth-Server den Server und wählen Sie Autorisieren, dann geben Sie den Zugriff im Fenster, das sich öffnet, frei. Nutzen Sie später bei Bedarf Erneut autorisieren. Funktioniert die Anmeldung nicht mehr, erhalten Admins bei Team-Servern (bzw. der Eigentümer bei persönlichen Servern) eine E-Mail mit dem Link des Servers, und Setall nennt diesen Link im Chat, wenn Sie den Server brauchen. Sie können verschiedene Server in getrennten Tabs autorisieren. Für denselben Server gilt das neueste Fenster. Starten Sie bei einer Adressänderung erneut. Ohne gültige Autorisierung zählt ein gespeicherter Server nicht als verbunden.
5. Bitten Sie Setall im Chat in einfachen Worten um die Aufgabe. Er sucht das passende Tool auf dem Server und nutzt es.

Ein ausgeschalteter Server behält seine Einstellungen, aber Setall nutzt ihn nicht, bis er wieder eingeschaltet wird. Sind für das Team externe Berechtigungen aktiviert, sind Team-MCP-Server in externen Kanälen standardmäßig aus; ein Admin kann in den Einstellungen eines Team-Servers **In externen Kanälen erlauben** einschalten, und freigegebene Team-Server zeigen das Abzeichen **External**. Persönliche MCP-Server funktionieren nie in geteilten oder externen Kanälen.

Öffnen Sie einen Server, um seine Tools zu sehen. Bei Team-Servern wählt ein Admin, bei persönlichen Servern die jeweilige Person dort oder im Chat für jedes Tool:

- **Auto**: Setall nutzt das Tool, wenn Sie darum bitten oder wenn ein nicht-destruktiver Aufruf als rein lesend ohne Außenwirkung gilt, und fragt sonst vorher.
- **Fragen**: Setall fragt jedes Mal, sogar vor dem Lesen.
- **Aus**: Niemand kann das Tool nutzen.

„Standard wiederherstellen“ entfernt diese Einstellungen, und die Regeln unten gelten wieder. Antwortet der Server nicht, erscheinen nur Tools mit gespeicherter Einstellung, und sie lassen sich nur zurücksetzen.

Admins können im Chat die externe Nutzung erlauben oder sperren. Prüfe die Verbindung, da Externe Ergebnisse sehen könnten.

## Grenzen

- Als schreibgeschützt markierte Tools laufen direkt. Bei als destruktiv markierten Tools fragt Setall immer. Bei allen anderen prüft Setall in Ihren Chats und bei Zielprüfungen, ob Sie darum gebeten haben (oder ob der Aufruf rein lesend ist), wer betroffen ist und ob etwas endgültig verloren geht. Im Zweifel [fragt Setall zuerst](approval-modes.md). Automatisierungen können nur die schreibgeschützten Tools nutzen und solche, die ein Admin auf Auto gesetzt hat. In externen Kanälen fragt Setall vor allem außer dem Lesen, auch bei Auto.
- [Live-Daten](sites.md) auf einer Seite nutzen nur Team-MCP-Server und werden nicht mehr aktualisiert, wenn ein Admin das Tool auf Fragen oder Aus setzt.
- Bei einem Team-Server nutzen alle Mitglieder dieselben Zugangsdaten, die der Admin eingegeben oder autorisiert hat. Persönliche Server nutzen nur die Zugangsdaten der jeweiligen Person und funktionieren ausschließlich in ihren Einzelchats und persönlichen geplanten Automatisierungen an ihren Direktchat (nicht in Kanälen, externen Kanälen, Zielen oder ereignisgesteuerten Automatisierungen). In autorisierten [Slack-Connect-Kanälen](channel-slack.md) und externen [Teams-Chats](channel-teams.md) stehen nur aktivierte Team-Server zur Verfügung, die ein Admin als **External** markiert hat.
- Die Adresse muss sicher (https) und öffentlich sein. Private Adressen und Adressen im lokalen Netzwerk werden abgelehnt, und Weiterleitungen werden nicht verfolgt.
- Nur Plugin-Dienste unterstützen die manuelle Registrierung einer OAuth-App. Ein Kontowechsel löscht die bisherige Anmeldung und Werkzeugauswahl.
- Zugangsdaten lassen sich nach dem Speichern nicht mehr ansehen. Das Bearbeiten der Anmeldung ersetzt sie. Wenn Sie den Server auf einen anderen Host umstellen, müssen Sie sie erneut eingeben, und wenn Sie die Adresse eines OAuth-Servers ändern, müssen Sie ihn erneut autorisieren.
- Ein Test listet bis zu 500 Tools auf und gibt nach 15 Sekunden auf.
- Fällt ein Server während einer Anfrage aus, schlägt dieser Tool-Aufruf fehl, und Setall sagt es Ihnen. Den Server kennzeichnet er nicht als defekt.

## Häufige Irrtümer

- „Nur Admins können einen eigenen MCP-Server hinzufügen.“ Admins fügen Team-Server hinzu; jedes Mitglied kann eigene persönliche (**Nur ich**) MCP-Server hinzufügen, solange die Einstellung im Team aktiviert ist.
- „Ein eigener MCP-Server erscheint unter den verbundenen Diensten.“ Team- und persönliche Server stehen unter Eigene; Team-Server werden geteilt, persönliche sind nur für Sie sichtbar.
- „Die Kennzeichnung als schreibgeschützt hat immer Vorrang.“ Wenn der Server das Tool auch als destruktiv kennzeichnet, fragt Setall. Ein Admin kann außerdem jedes Tool auf Fragen oder Aus setzen.
