---
id: change-settings-in-chat
title: Einstellungen im Chat ändern
summary: Bitten Sie Setall, Ihren Namen, Ihre Sprache oder Ihr Modell zu ändern oder einen Chat umzubenennen, anzuheften oder zu archivieren. Admins ändern auch Team, Skills, Integrationen und Einladungen.
---

## Überblick

Viele Einstellungen kann Setall für Sie nachsehen oder ändern, ohne dass Sie die Web-Konsole öffnen. An beiden Stellen gelten dieselben Berechtigungen.

| Wer | Worum Sie bitten können |
| --- | --- |
| Alle, für sich selbst | Eigenen Namen, Sprache, Zeitzone und [persönliches Modell](model-selection.md) (falls freigeschaltet) ansehen oder ändern. Im Einzelchat mit Setall auch die [Websites, bei denen Sie angemeldet bleiben](use-websites.md), ansehen oder entfernen und Ihre [angemeldeten Geräte](signed-in-devices.md) ansehen oder abmelden |
| Alle, für das Team | Teameinstellungen, integrierte Skills, eigene APIs und MCP-Server ansehen. Automatisierungsvorlagen ansehen. Die Admins um mehr Guthaben bitten. [Einen Skill einreichen](skill-submissions.md) |
| Admins, für das Team | Name, Bild, Antwortsprache, Zeitzone und Standardmodell des Teams ändern, ebenso den Namen, den Setall verwendet. Team-Skills, integrierte Skills, die [Abwesenheitsvertretung](proactive-updates.md), die [Nutzung von Websites](use-websites.md) oder persönliche MCP-Server und REST-APIs von Mitgliedern ein- oder ausschalten. Setalls eigene Prüfungen einschalten, pausieren oder fortsetzen. |
| Admins, für Personen | Mitglieder einladen. Offene Einladungen auflisten, erneut senden oder zurückziehen. Den Einladungslink ausschalten |
| Admins, für Tools | Eine [eigene API](custom-integrations.md) oder einen [MCP-Server](custom-mcp-servers.md) umbenennen, ein- oder ausschalten. Einen MCP-Server testen. Eine API, einen MCP-Server oder ein [Teamkonto](connected-accounts.md) für externe Kanäle freigeben oder sperren |
| Admins, für Chat-Apps | In [Slack](channel-slack.md) Modelle, Antworten ohne @Erwähnung und, falls verfügbar, externen Zugriff und Versand prüfen oder ändern. Kanalmodelle und Zugriff für Microsoft Teams wählen |

Was im Chat sonst noch geht, erklären andere Artikel: [verbundene Konten](connected-accounts.md), [Docs](online-docs.md), [Automatisierungen](scheduled-tasks.md), [Slack-Kanäle](channel-slack.md) sowie [Kommunikationsstil und Anweisungen](personalization-and-brand-kit.md) des Teams.

## Verfügbarkeit und Voraussetzungen

Nutzen Sie den Web-Chat, Ihr verknüpftes WhatsApp, Telegram oder iMessage oder einen verifizierten internen Chat in Slack oder Microsoft Teams. In einem internen Gruppenchat oder Kanal in Teams können alle die Freigabekarte lesen, aber nur Sie können antworten. In Slack-Connect-Kanälen, Chats mit Gästen, ungeprüften Chats und Automatisierungen ist das nicht möglich.

Persönliche Einstellungen setzen ein Setall-Konto voraus, mit dem Sie sich anmelden können. Wenn Sie Setall nur über Slack oder Teams nutzen, stammt Ihr Name aus dieser App.

## Verwendung

Sagen Sie im Einzelchat „Setze meine Abteilung in diesem Team auf Finanzen“ oder „Leere meine Abteilung“. Das wird sofort gespeichert. Sobald ein Admin sie unter Mitglieder bestätigt, können Sie mit [Konten, die mit dieser Abteilung geteilt sind](department-accounts.md), Daten lesen. Die Abteilung anderer können Sie nicht ändern.

Hängen Sie ein Bild an und sagen Sie „Nimm dieses Bild für mein Setall-Profil“ oder bitten Sie „Entferne mein Profilbild“. Nur Ihr eigenes Bild ändert sich, sofort. Teammitglieder sehen es in der angemeldeten Web-App; Ihr Bild in Chat-Apps bleibt gleich. Die [Grenzen im Profil](console-overview.md) gelten auch im Chat.

Sagen Sie Setall zum Beispiel „Beginne meine Wochenberichte mit den Beschlüssen.“ Setall kann diesen Wunsch ohne Rückfrage speichern. Mit „Nenne die Beschlüsse künftig am Ende“ ändern Sie diese Vorgabe. Passen mehrere Notizen, bearbeiten Sie sie im Profil. In einem Kanal bestätigt Setall die Änderung, ohne die alte Notiz zu zitieren. Unter Profil → Persönlicher Kontext können Sie die Notizen in Markdown bearbeiten, Änderungen verwerfen oder den Text löschen und speichern. Teammitglieder und Admins können Ihre Notizen nicht sehen. Setall nutzt sie für Ihre Anfragen in diesem Team. In internen Kanälen und Gruppenchats passt Setall den Stil an die fragende Person an. Ihre Notizen bleiben dann in Setalls Erinnerung an dieses Gespräch. Setall ist angewiesen, sie nie preiszugeben, aber notieren Sie nichts Vertrauliches. Auch Ihre persönlichen Automatisierungen nach Zeitplan richten sich danach. Team-Automatisierungen und solche bei einem Ereignis verwenden sie nie.

- „Stelle meine Sprache auf Deutsch und meine Zeitzone auf Berlin.“ Änderungen an Ihren eigenen Einstellungen gelten sofort.
- „Welche Modelle kann ich nutzen? Mach Claude Haiku zu meinem Standard.“
- In einem Ihrer [weiteren Web-Chats](several-chats.md): „Benenne diesen Chat in Bürostühle um“, „Hefte ihn an“ oder „Archiviere ihn“. „Löse ihn wieder“ oder „Hol ihn aus dem Archiv“ macht das rückgängig. Ein archivierter Chat kommt zurück, sobald Setall dort wieder schreibt. Beim Hauptchat, bei einem Ziel und bei Chats, in denen Sie gerade nicht sind, geht das nicht, und löschen kann Setall Chats nicht.
- „Benenne unser Team in North Wind um und antworte auf Portugiesisch.“ Setall ändert beides und sagt es Ihnen. Wenn es [zuerst fragt](approval-modes.md), zeigt die Karte die aktuellen und die neuen Werte. Bei einem neuen Standardmodell nennt die Karte auch die Zahl der betroffenen Mitglieder.
- „Du heißt jetzt Momo“ oder „Nimm dieses Bild für unser Team.“ Hängen Sie das Bild an. „Verwende wieder deinen normalen Namen“ stellt den Standard wieder her.
- „Schalte den Skill für Anzeigenbibliotheken für das Team aus.“
- „Beantworte in Slack Sachfragen für Abwesende.“ oder „Pausiere Heartbeat.“ Siehe [Systemroutinen und Vertretung](proactive-updates.md).
- „Funktioniert unser MCP-Server Orders noch?“ Setall testet die Verbindung und listet die Tools auf.
- „Nutze die API Order desk nicht mehr in externen Kanälen.“
- „Nimm Claude Haiku in diesem Kanal.“ Nennen Sie sonst den Slack-Kanal.
- „Können Externe in #partner Setall fragen?“ oder „Erlaube ihnen das dort.“ Prüfen Sie vor der Freigabe den Kanal. „Pausiere Setall in allen externen Slack-Kanälen“ gilt für den gesamten Workspace.
- „Lade ana@example.com und leo@example.com ein.“ Bei Personen außerhalb des Unternehmens oder ab 10 Personen fragt Setall vorher nach. Sie können bis zu 20 Personen auf einmal einladen.
- „Wer hat unsere Einladung noch nicht angenommen?“ oder „Zieh die Einladung für leo@example.com zurück.“
- „Nur ana@example.com soll Setall in Teams nutzen“ oder „Nimm Claude Haiku im Teams-Kanal deals.“ Die Zugriffsliste und Kanäle anderer Teams-Teams zeigt Setall nur im privaten Chat; ein Teams-Kanal listet nur die Kanäle seines eigenen Teams.
- „Bitte unsere Admins um mehr Guthaben.“ Die Anfrage nennt die Admins, die eine E-Mail erhalten. Alle 10 Minuten ist eine Anfrage möglich.
- „Welche Automatisierungsvorlagen passen zu uns?“

Ändert sich eine Einstellung, nachdem Setall Ihnen die Anfrage gezeigt hat, gilt die Freigabe nicht mehr. Bitten Sie erneut darum, um die aktuellen Werte zu sehen.

Im Einzelchat können Sie Ihre App trennen oder Kontofreigaben ändern. Admins können externen Zugriff erlauben und API-Methodenrechte ändern. In verifizierten internen Chats kann ein Admin auch [einen externen Skill](skills.md) aus einer ZIP-Datei, einem Ordner oder einem öffentlichen Repository installieren. Setall zeigt immer zuerst eine Vorschaukarte mit gekennzeichneten Skripten und Ersetzungen. Prüfen Sie sie vor der Freigabe; Abbrechen lässt die Team-Skills unverändert. Mitglieder können stattdessen einen Entwurf bei den Admins einreichen.

## Grenzen

Das bleibt in der Web-Konsole:

- Die Anmeldung bei Diensten mit einem neuen eigenen MCP-Server sowie das Eingeben oder Ansehen von Schlüsseln und Passwörtern.
- Tarife, Käufe, automatisches Aufladen und Rechnungen.
- Jemanden als Admin einladen oder diese Einladung erneut senden, Rollen ändern und Mitglieder entfernen.
- Den Einladungslink erstellen, zurücksetzen oder ansehen.
- Setall in Teams wieder für alle öffnen, nachdem die Nutzung auf ausgewählte Personen beschränkt wurde.
- Ihr Konto oder das Team löschen.
- Die [Darstellung der Konsole](console-overview.md), die Sie in jedem Browser einzeln wählen.

Setall zeigt im Chat nie die Adresse oder die Schlüssel einer API oder eines Servers. Ohne eingerichtete E-Mail kopiert ein Admin die Einladungslinks unter Mitglieder, und Guthabenanfragen sind nicht möglich.

## Häufige Irrtümer

- „Alle im Kanal können meine Änderung freigeben.“ Das kann nur die Person, die gefragt hat.
- „Wenn ich meine Sprache ändere, ändert sich die des Teams.“ Ihre Sprache und die Antwortsprache des Teams sind getrennte Einstellungen.
- „Setall kann jemanden zum Admin machen, wenn ich zustimme.“ Setall lädt nur Mitglieder ein. Rollen ändert ein Admin unter Mitglieder.
