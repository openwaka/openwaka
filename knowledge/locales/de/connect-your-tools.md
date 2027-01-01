---
id: connect-your-tools
title: Ihre Tools verbinden
summary: Verbinden Sie Konten bei externen Diensten auf der Seite Integrationen, damit Setall darin lesen und handeln kann, wenn Sie im Chat darum bitten.
checked: 2026-12-31
---

## Überblick

Sobald ein Konto verbunden ist, kann Setall in externen Diensten arbeiten, etwa in Shops, Werbenetzwerken und Business-Apps. Bitten Sie um etwas, findet er die passende Aktion im Dienst, prüft, was die Aktion braucht, und führt sie mit einem Konto aus, das Sie nutzen können.

Bei den meisten Social-Media- und Werbeplattformen meldet sich ein Team-Admin für das ganze Team an. Früher verbundene App-Konten bleiben nutzbar. Für Reddit-Beiträge und TikTok Shop nutzen Sie die normale App-Verbindung.

## Verfügbarkeit und Voraussetzungen

Alles wird auf der Seite Integrationen der Setall-Web-Konsole eingerichtet. Verbundene Dienste funktionieren nur, wenn Ihre Installation den Integrationskatalog eingerichtet hat. Ist das nicht der Fall, zeigt die Seite Integrationen „Der Integrationskatalog ist in dieser Bereitstellung nicht eingerichtet“. [Eigene REST-APIs](custom-integrations.md) und MCP-Server funktionieren auch ohne ihn.

Jedes Mitglied kann ein privates Konto oder eines für das ganze Team verbinden und ein privates später teilen. Sie verwalten die Konten, die Sie verbinden. Admins verwalten alle Teamkonten. Siehe [Private, geteilte und Teamkonten](connected-accounts.md).

## Verwendung

Während Social-Media- und Werbekonten geladen werden, können Sie weiter in den Apps und eigenen Integrationen stöbern. Fehlt eine Liste, wählen Sie **Erneut versuchen**.

Wenn der [Skill](skills.md) den Dienst nennt, können Sie auch in den Skill-Details **Verbinden** wählen. Ist die Anmeldung für ein Social-Media-Konto abgelaufen, können Admins **Erneut verbinden** wählen. Bei mehreren abgelaufenen Konten wählen sie zuerst eines aus.

Auch das öffentliche Verzeichnis Integrationen führt nach Auswahl und Anmeldung zu einem Entwurf im Webchat. Bearbeiten oder verwerfen Sie ihn. Zugriff müssen Sie gesondert erlauben.

Teams mit Vorschau sehen **Plugins** statt **Integrationen**. Unter **Hinzugefügt** finden Sie installierte Plugins, sichtbare Konten und Hinweise zu Verbindungen. Unter **Weitere Plugins** zeigt ein Klick auf die Karte Tools und Skills. Admins können das Plugin installieren. Mitglieder können darum bitten. Suchen Sie nach Name oder Dienst. Leeren Sie das Suchfeld, um wieder alle zu sehen. Wird nichts gefunden, prüfen Sie den öffentlichen GitHub-Ordner oder den Inhalt der ZIP-Datei. Für API oder MCP wählen Sie „Plugin hinzufügen“.

Sie können die Installation per E-Mail anfragen oder nur den Link zum Plugin kopieren. Beim Kopieren wird keine Nachricht gesendet. Die App-Seite zeigt Skills, die diese App nennen, ohne ein Konto festzulegen. Social-Media- und Werbekonten sind getrennt. Beispiele öffnen einen Entwurf in einem neuen Tab. Sie entscheiden, wann Sie ihn senden. Wenn die App Ereignisse unterstützt, stehen Vorschläge für Benachrichtigungen wie Kundenbeschwerden auf der Gmail-Seite in einem eigenen Abschnitt. Ein Klick öffnet einen Entwurf in einem neuen Tab, ohne ein Postfach auszuwählen. Bearbeiten und senden Sie die Anfrage, um die Einrichtung zu starten.

1. Unter Integrationen in der Konsole suchen oder nach Kategorie filtern. Bei Beliebt stehen die meistgenutzten Dienste zuerst; Sortieren nach Namen geht auch. Weiterscrollen zeigt mehr. Genutzte Dienste stehen unter Verbunden.
2. Dienst öffnen, Konto hinzufügen, Namen vergeben und Zugriff wählen (privat oder fürs Team).
3. Im Fenster des Dienstes den Zugriff genehmigen. Schließt sich das Fenster, ist der Vorgang beendet. Bei blockiertem Fenster den angezeigten Link öffnen. Alternativ je nach Dienst API-Schlüssel einfügen oder Zugangsdaten eingeben.
4. Fragen Sie im Webchat etwa nach den Bestellungen von gestern. Nachdem Sie ein Konto einer App wie Gmail oder Notion hinzugefügt haben, schlägt die Seite Ereignisse vor, auf die Setall [achten kann](event-triggers.md). Wählen Sie eines aus, um es im Webchat zu bearbeiten und zu senden. Im Chat bietet Setall das eventuell einmal an.

Lehnt der Dienst den API-Schlüssel oder die Zugangsdaten ab und nennt einen Grund, sehen nur Sie diesen auf der Seite.

Auch per Webchat, Slack, Teams, Telegram, WhatsApp oder iMessage können Sie eine Verbindung anfordern. In geprüften internen Slack-Räumen bleibt die Karte im Thread und öffnet sich nur für Sie. Dort wählen Sie, wer das Konto nutzen darf: bei Admins ist das Team vorausgewählt, sonst nur Sie. Persönliche Konten verwalten Sie per DM. Wählen Sie nur sich, darf Setall das Konto dort auch lesen, und alle sehen die Ergebnisse. Die erste Änderung bestätigen Sie weiterhin. Freigeschaltete Slack-Connect-Räume nutzen nur als **Extern** markierte Teamkonten (anfangs aus). Dort keine Konten verbinden oder trennen. Andere externe, Gast- oder ungeprüfte Räume haben keinen Zugriff.

Ist das einzige Konto des gewählten Typs abgelaufen, verbindet Setall es erneut, sofern Sie kein weiteres verlangen. Der private Link gilt eine Stunde und kommt in Slack-Räumen mit Prüfung per DM. Öffnen Sie ihn, prüfen Sie den vorgeschlagenen Namen und genehmigen Sie den Zugriff beim Dienst. Die Seite bietet auch aktive Konten an. Falls nicht angegeben, wählen Sie dort, wer das Konto nutzen darf. Beim erneuten Verbinden eines abgelaufenen Kontos entfällt diese Seite, wenn Sie als Sie selbst angemeldet sind. Danach setzt Setall Ihren Auftrag fort. Haben Sie vorher etwas anderes geschrieben, meldet Setall, sobald das Konto verbunden ist, und fragt, ob es weitergehen soll. Schlägt die Anmeldung fehl oder läuft sie ab, schreiben Sie „noch einmal versuchen“.

Zum Trennen im Chat Dienst, Kontonamen und Typ prüfen. Nur Sie bestätigen Ihren Auftrag. Sie dürfen verwaltete Konten trennen, Admins jedes Teamkonto. Das entzieht Setall beim Dienst den Zugriff. WhatsApp, Telegram, iMessage und Slack trennen Sie unter Chat-Apps. Verbinden Sie Chatdienste unter „Chat-Apps“. Für abgelaufene Altverbindungen unter „Integrationen“ ist keine erneute Anmeldung möglich. Nach dem Trennen können Sie sie weder erneut hinzufügen noch über „Chat-Apps“ wiederherstellen.

Manche Dienste verlangen eine registrierte OAuth-App. Ist eine App der Installation in den Diensteinstellungen angegeben, können alle ihre Konten verbinden. Sonst oder für eine eigene App hinterlegt ein Admin dort Client-ID und vollständiges, unmaskiertes Geheimnis, verwendet die angezeigte Rückrufadresse und wählt Berechtigungen. Bis dahin nennt die Seite die zuständigen Admins und bietet **Link kopieren**. Danach autorisieren sie ihre Konten selbst.

Beim Ersetzen oder Entfernen der Team-App müssen alle darüber verbundenen Konten einschließlich privater neu angemeldet werden. Ohne eigene App greift die App der Installation oder Plattform, falls vorhanden. Sonst erneut einrichten.

Microsoft kann verlangen, dass ein Administrator Setall genehmigt, etwa bei OneDrive, Outlook oder [SharePoint](sharepoint.md). Schließen Sie diese Seite. Die Seite des Dienstes zeigt dann **Genehmigungslink kopieren**, ebenso die Seite hinter einem Anmeldelink aus dem Chat. Senden Sie ihn an den Microsoft-Administrator Ihrer Organisation. Nach einer Genehmigung können sich alle dort verbinden. Gibt es keinen Link, verbindet der Administrator zuerst das eigene Konto und stimmt für die Organisation zu.

Zusatzfelder ausfüllen, Listen zeilenweise, beim Ersetzen Geheimnisse erneut eingeben. Bei QuickBooks Online für Produktionsschlüssel `production`, für Entwicklungsschlüssel `sandbox` wählen.

In [Teams](channel-teams.md) können Sie in geprüften internen Kanälen und Gruppen Teamkonten verbinden und nutzen. Automatisierungen dort nutzen sie auch. Persönliche Konten nur privat. Externe Räume nutzen nur Teamkonten mit dem Abzeichen **External**, sobald ein Admin das erlaubt.

## Grenzen

- Erkennt Setall den Dienst nicht, prüfen Sie den Namen unter Integrationen. Fordern Sie für abgelaufene oder verwendete Links einen neuen an. Wenn die Seite sagt, dass Sie mit einem anderen Konto angemeldet sind, wechseln Sie es dort. Automatisierungen senden keine Anmeldelinks. Ihr Ergebnis verlinkt die Seite des Dienstes.
- Setall nutzt nur Aktionen, die der Dienst anbietet. Vor riskanten Schritten [fragt Setall nach](approval-modes.md). Prüfen Sie die [Tool-Berechtigungen pro Konto](connected-accounts.md).
- Läuft eine Änderung in ein Zeitlimit, kann Setall nicht sagen, ob sie stattgefunden hat. Er prüft das Ergebnis, bevor er es erneut versucht.
- Bei Katalogdiensten gehen API-Schlüssel und Zugangsdaten an den Integrationsanbieter, der die Anmeldung und die Aktionen ausführt. Setall speichert sie nicht.

## Häufige Irrtümer

- „Um aus dem Chat zu verbinden, sende ich Setall mein Passwort oder meinen Schlüssel.“ Der Chat gibt Ihnen nur einen Link: Sie melden sich beim Dienst selbst an oder geben Schlüssel oder Zugangsdaten auf der geöffneten Seite ein, nie im Chat.
- „Jeder Dienst im Katalog ist sofort nutzbar.“ Ein Dienst funktioniert erst, nachdem jemand ein Konto dafür verbunden hat.
- „Verbundene Dienste und eigene MCP-Server sind dasselbe.“ Eigene MCP-Server werden separat über Eigene hinzufügen angelegt (Team-Server von Admins, persönliche Server von jedem Mitglied, wenn erlaubt). Setall kann beide nutzen.
