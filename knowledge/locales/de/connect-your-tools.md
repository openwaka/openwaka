---
id: connect-your-tools
title: Ihre Tools verbinden
summary: Verbinden Sie Konten bei externen Diensten auf der Seite Integrationen, damit Waka darin lesen und handeln kann, wenn Sie im Chat darum bitten.
source: 11a854ba4e53
---

## Überblick

Sobald ein Konto verbunden ist, kann Waka in externen Diensten arbeiten, etwa in Shops, Werbenetzwerken und Business-Apps. Bitten Sie um etwas, findet er die passende Aktion im Dienst, prüft, was die Aktion braucht, und führt sie mit einem Konto aus, das Sie nutzen können.

## Verfügbarkeit und Voraussetzungen

Alles wird auf der Seite Integrationen der Waka-Web-Konsole eingerichtet. Verbundene Dienste funktionieren nur, wenn Ihre Installation den Integrationskatalog eingerichtet hat. Ist das nicht der Fall, zeigt die Seite Integrationen „Der Integrationskatalog ist in dieser Bereitstellung nicht eingerichtet“, und Waka kann keinen Dienst nutzen. [Eigene REST-APIs](custom-integrations.md) und MCP-Server funktionieren auch ohne ihn.

Jedes Mitglied kann ein privates Konto verbinden und es später mit ausgewählten Personen oder dem ganzen Team teilen. Nur Admins können ein Teamkonto direkt verbinden. Siehe [Private, geteilte und Teamkonten](connected-accounts.md).

## Verwendung

Hat Waka Ihnen in Slack geschrieben, wählen Sie dort **Loslegen**, um Ihre eigenen Tools zu verbinden, ohne sich bei Waka anzumelden. Danach erhalten Sie ein [erstes Update](proactive-updates.md). Die Seite funktioniert 30 Tage, und nur Sie können diese Konten nutzen.

Auch das öffentliche Verzeichnis Integrationen führt nach Auswahl und Anmeldung zu einem Entwurf im Webchat. Bearbeiten oder verwerfen Sie ihn. Zugriff müssen Sie gesondert erlauben.

1. Unter Integrationen in der Konsole suchen oder nach Kategorie filtern. Bei Beliebt stehen die meistgenutzten Dienste zuerst; Sortieren nach Namen geht auch. Weiterscrollen zeigt mehr. Genutzte Dienste stehen unter Verbunden.
2. Dienst öffnen, Konto hinzufügen, Namen vergeben und Zugriff wählen (privat oder als Admin fürs Team).
3. Im Fenster des Dienstes den Zugriff genehmigen. Schließt sich das Fenster, ist der Vorgang beendet. Bei blockiertem Fenster den angezeigten Link öffnen. Alternativ je nach Dienst API-Schlüssel einfügen oder Zugangsdaten eingeben.
4. Fragen Sie im Webchat etwa nach den Bestellungen von gestern. Nachdem Sie ein Konto einer App wie Gmail oder Notion hinzugefügt haben, schlägt die Seite Ereignisse vor, auf die Waka [achten kann](event-triggers.md). Wählen Sie eines aus, um es im Webchat zu bearbeiten und zu senden. Im Chat bietet Waka das eventuell einmal an.

Auch per Webchat, Slack, Telegram oder WhatsApp können Sie eine Verbindung anfordern. In geprüften internen Slack-Räumen verbinden Admins standardmäßig Teamkonten, falls erlaubt, andere private Konten. Persönliche Anmeldung und Verwaltung per DM, Teamkarte im Thread. Ersten persönlichen Zugriff extra bestätigen. Freigeschaltete Slack-Connect-Räume nutzen nur als **Extern** markierte Teamkonten (anfangs aus, erfordert **Teamkonten in Slack-Kanälen**). Dort keine Konten verbinden oder trennen. Andere externe, Gast- oder ungeprüfte Räume haben keinen Zugriff.

Mitglieder bekommen fürs Team keinen Link und wenden sich an Admins. Ist das einzige Konto des gewählten Typs abgelaufen, verbindet Waka es erneut, sofern Sie kein weiteres verlangen. Der private Link gilt eine Stunde und kommt in Slack-Räumen mit Prüfung per DM. Öffnen Sie ihn, prüfen Sie den vorgeschlagenen Namen und genehmigen Sie den Zugriff beim Dienst. Die Seite bietet auch aktive Konten an. In DMs wählen Admins dort, wer das Konto nutzen darf, falls nicht angegeben. Beim erneuten Verbinden entfällt diese Seite, wenn Sie als Sie selbst angemeldet sind. Abschluss und Abbruch aktualisieren die Karte. Waka setzt Ihren Auftrag sofort fort.

Zum Trennen im Chat Dienst, Kontonamen und Typ prüfen. Nur Sie bestätigen Ihren Auftrag. Sie dürfen verwaltete Konten trennen, Admins jedes Teamkonto. Das entzieht Waka beim Dienst den Zugriff. WhatsApp, Telegram, iMessage und Slack trennen Sie unter Chat-Apps.

Manche Dienste verlangen eine registrierte OAuth-App. Ist eine App der Installation in den Diensteinstellungen angegeben, können alle ihre Konten verbinden. Sonst oder für eine eigene App hinterlegt ein Admin dort Client-ID und vollständiges, unmaskiertes Geheimnis, verwendet die angezeigte Rückrufadresse und wählt Berechtigungen. Bis dahin werden Mitglieder an Admins verwiesen. Danach autorisieren sie ihre Konten selbst.

Beim Ersetzen oder Entfernen der Team-App müssen alle darüber verbundenen Konten einschließlich privater neu angemeldet werden. Ohne eigene App greift die App der Installation oder Plattform, falls vorhanden. Sonst erneut einrichten.

Microsoft kann verlangen, dass ein Administrator Waka genehmigt, etwa bei OneDrive oder Outlook. Schließen Sie diese Seite. Die Seite des Dienstes zeigt dann **Genehmigungslink kopieren**, ebenso die Seite hinter einem Anmeldelink aus dem Chat. Senden Sie ihn an den Microsoft-Administrator Ihrer Organisation. Nach einer Genehmigung können sich alle dort verbinden. Gibt es keinen Link, verbindet der Administrator zuerst das eigene Konto und stimmt für die Organisation zu.

Zusatzfelder ausfüllen, Listen zeilenweise, beim Ersetzen Geheimnisse erneut eingeben. Bei QuickBooks Online für Produktionsschlüssel `production`, für Entwicklungsschlüssel `sandbox` wählen.

In [Teams](channel-teams.md) Anmeldung und persönliche Konten nur privat. Geprüfte interne Kanäle und Gruppen nutzen vorhandene Teamkonten, auch in Automatisierungen. Externe Räume nutzen nur Teamkonten mit dem Abzeichen **External**, sobald ein Admin das erlaubt.

## Grenzen

- Katalogdienste, die einen API-Schlüssel oder eingegebene Zugangsdaten brauchen, werden auf der Seite Integrationen verbunden. Ein Chat-Link kann sie nicht hinzufügen.
- Erkennt Waka den Dienst nicht, prüfen Sie den Namen unter Integrationen. Fordern Sie für abgelaufene oder verwendete Links einen neuen an. Automatisierungen senden keine Anmeldelinks.
- Waka nutzt nur Aktionen, die der Dienst anbietet. Ausgehende und destruktive Aktionen fragen standardmäßig nach. Prüfen Sie die [Tool-Berechtigungen pro Konto](connected-accounts.md).
- Läuft eine Änderung in ein Zeitlimit, kann Waka nicht sagen, ob sie stattgefunden hat. Er prüft das Ergebnis, bevor er es erneut versucht.
- Bei Katalogdiensten gehen API-Schlüssel und Zugangsdaten an den Integrationsanbieter, der die Anmeldung und die Aktionen ausführt. Waka speichert sie nicht.

## Häufige Irrtümer

- „Um aus dem Chat zu verbinden, sende ich Waka mein Passwort oder meinen Schlüssel.“ Der Chat gibt Ihnen nur einen Link: Sie melden sich beim Dienst selbst an, und Schlüssel werden auf der Seite Integrationen eingegeben, nie im Chat.
- „Jeder Dienst im Katalog ist sofort nutzbar.“ Ein Dienst funktioniert erst, nachdem jemand ein Konto dafür verbunden hat.
- „Verbundene Dienste und eigene MCP-Server sind dasselbe.“ Eigene MCP-Server fügen Admins separat hinzu, über Eigene hinzufügen.
