---
id: change-settings-in-chat
title: Einstellungen im Chat ändern
summary: Bitten Sie Waka, Ihren Namen, Ihre Sprache oder Ihr Modell zu ändern. Admins können auch Team, Skills und MCP-Server anpassen oder Mitglieder einladen.
source: 747f7ff3eb01
---

## Überblick

Viele Einstellungen kann Waka für Sie nachsehen oder ändern, ohne dass Sie die Web-Konsole öffnen. An beiden Stellen gelten dieselben Berechtigungen.

| Wer | Worum Sie bitten können |
| --- | --- |
| Alle, für sich selbst | Eigenen Namen, Sprache, Zeitzone und [persönliches Modell](model-selection.md) ansehen oder ändern. Im Einzelchat mit Waka auch die [Websites, bei denen Sie angemeldet bleiben](use-websites.md), ansehen oder entfernen |
| Alle, für das Team | Teameinstellungen, integrierte Skills und eigene MCP-Server ansehen. Automatisierungsvorlagen ansehen. Die Admins um mehr Guthaben bitten |
| Admins | Name, Antwortsprache, Zeitzone und Standardmodell des Teams ändern. Integrierte Skills oder die [Abwesenheitsvertretung](proactive-updates.md) ein- oder ausschalten. Wakas eigene Prüfungen einschalten, pausieren oder fortsetzen. In einem internen Slack-Kanal [Antworten ohne @Erwähnung](channel-slack.md) ein- oder ausschalten. Eigene MCP-Server testen, umbenennen, ein- oder ausschalten. Personen als Mitglieder einladen. Modelle für Kanäle in Microsoft Teams wählen und festlegen, wer Waka dort nutzen kann |

Was im Chat sonst noch geht, erklären andere Artikel: [verbundene Konten](connected-accounts.md), [Docs](online-docs.md), [geplante Aufgaben](scheduled-tasks.md), [Slack-Kanäle](channel-slack.md) sowie [Kommunikationsstil und Anweisungen](personalization-and-brand-kit.md) des Teams.

## Verfügbarkeit und Voraussetzungen

Nutzen Sie den Web-Chat, Ihr verknüpftes WhatsApp, Telegram oder iMessage oder einen verifizierten internen Slack-Chat. In Microsoft Teams, Slack-Connect-Kanälen, Chats mit Gästen, ungeprüften Chats und geplanten Aufgaben ist das nicht möglich.

Persönliche Einstellungen setzen ein Waka-Konto voraus, mit dem Sie sich anmelden können. Wenn Sie Waka nur über Slack nutzen, stammt Ihr Name aus Slack.

## Verwendung

Sagen Sie Waka zum Beispiel „Beginne meine Wochenberichte mit den Beschlüssen.“ Waka kann diesen Wunsch ohne Rückfrage speichern. Unter Profil → Persönlicher Kontext können Sie die Notizen in Markdown bearbeiten, Änderungen verwerfen oder den Text löschen und speichern. Teammitglieder und Admins können Ihre Notizen nicht sehen. Waka nutzt sie für Ihre Anfragen in diesem Team. In internen Kanälen und Gruppenchats passt Waka den Stil an die fragende Person an. Ihre Notizen bleiben dann in Wakas Erinnerung an dieses Gespräch. Waka ist angewiesen, sie nie preiszugeben, aber notieren Sie nichts Vertrauliches. Auch Ihre persönlichen geplanten Aufgaben richten sich danach. Teamaufgaben und Ereignisaktionen verwenden sie nie.

- „Stelle meine Sprache auf Deutsch und meine Zeitzone auf Berlin.“ Änderungen an Ihren eigenen Einstellungen gelten sofort.
- „Welche Modelle kann ich nutzen? Mach Claude Haiku zu meinem Standard.“
- „Benenne unser Team in North Wind um und antworte auf Portugiesisch.“ Waka zeigt die aktuellen und die neuen Werte. Erst nach Ihrer Freigabe ändert sich etwas. Bei einem neuen Standardmodell steht auch dabei, wie viele Mitglieder betroffen sind.
- „Schalte den Skill für Anzeigenbibliotheken für das Team aus.“
- „Beantworte in Slack Sachfragen für Abwesende.“ oder „Pausiere Heartbeat.“ Siehe [Systemroutinen und Vertretung](proactive-updates.md).
- „Funktioniert unser MCP-Server Orders noch?“ Waka testet die Verbindung und listet die Tools auf.
- „Lade ana@example.com und leo@example.com ein.“ Prüfen Sie vor der Freigabe jede Adresse. Sie können bis zu 20 Personen auf einmal einladen.
- „Nur ana@example.com soll Waka in Teams nutzen“ oder „Nimm Claude Haiku im Teams-Kanal deals.“ Die aktuelle Liste und die Kanäle zeigt Waka nur im privaten Chat.
- „Bitte unsere Admins um mehr Guthaben.“ Die Anfrage nennt die Admins, die eine E-Mail erhalten. Alle 10 Minuten ist eine Anfrage möglich.
- „Welche Automatisierungsvorlagen passen zu uns?“

Ändert sich eine Einstellung, nachdem Waka Ihnen die Anfrage gezeigt hat, gilt die Freigabe nicht mehr. Bitten Sie erneut darum, um die aktuellen Werte zu sehen.

## Grenzen

Das bleibt in der Web-Konsole:

- Die Anmeldung bei Diensten mit einem neuen eigenen MCP-Server sowie das Eingeben oder Ansehen von Schlüsseln und Passwörtern.
- Tarife, Käufe, automatisches Aufladen und Rechnungen.
- Jemanden als Admin einladen, Rollen ändern, Mitglieder entfernen und den Einladungslink verwalten.
- Ein Konto oder einen MCP-Server für externe Slack-Kanäle öffnen und ein Konto mit dem ganzen Team teilen. Ein Server, der bereits für externe Kanäle offen ist, wird unter Integrationen eingeschaltet.
- Waka in Teams wieder für alle öffnen, nachdem die Nutzung auf ausgewählte Personen beschränkt wurde.
- Skills als Dateien hochladen sowie Ihr Konto oder das Team löschen.

Waka zeigt im Chat nie die Adresse oder die Schlüssel eines Servers. Ohne eingerichtete E-Mail kopiert ein Admin die Einladungslinks unter Mitglieder, und Guthabenanfragen sind nicht möglich.

## Häufige Irrtümer

- „Alle im Kanal können meine Änderung freigeben.“ Das kann nur die Person, die gefragt hat.
- „Wenn ich meine Sprache ändere, ändert sich die des Teams.“ Ihre Sprache und die Antwortsprache des Teams sind getrennte Einstellungen.
- „Waka kann jemanden zum Admin machen, wenn ich zustimme.“ Waka lädt nur Mitglieder ein. Rollen ändert ein Admin unter Mitglieder.
