---
id: connect-your-tools
title: Ihre Tools verbinden
summary: Verbinden Sie Konten bei externen Diensten auf der Seite Integrationen, damit Waka darin lesen und handeln kann, wenn Sie im Chat darum bitten.
source: 637838094958
---

## Überblick

Sobald ein Konto verbunden ist, kann Waka in externen Diensten arbeiten, etwa in Shops, Werbenetzwerken und Business-Apps. Bitten Sie um etwas, findet er die passende Aktion im Dienst, prüft, was die Aktion braucht, und führt sie mit einem Konto aus, das Sie nutzen können.

## Verfügbarkeit und Voraussetzungen

Alles wird auf der Seite Integrationen der Waka-Web-Konsole eingerichtet. Verbundene Dienste funktionieren nur, wenn Ihre Installation den Integrationskatalog eingerichtet hat. Ist das nicht der Fall, zeigt die Seite Integrationen „Der Integrationskatalog ist in dieser Bereitstellung nicht eingerichtet“, und Waka kann keinen Dienst nutzen. Eigene MCP-Server funktionieren auch ohne ihn.

Jedes Mitglied kann ein privates Konto verbinden und es später mit ausgewählten Personen oder dem ganzen Team teilen. Nur Admins können ein Teamkonto direkt verbinden. Siehe [Private, geteilte und Teamkonten](connected-accounts.md).

## Verwendung

Sie können auch im Verzeichnis Integrationen auf der öffentlichen Website beginnen. Wenn Sie einen Dienst wählen, öffnet sich nach der Anmeldung ein Entwurf einer Anfrage im Web-Chat. Sie können den Entwurf bearbeiten oder verwerfen. Sie müssen den Zugriff weiterhin autorisieren, bevor Waka Ihr Konto nutzen kann.

1. Öffnen Sie Integrationen in der Web-Konsole. Suchen Sie den Dienst oder grenzen Sie die Liste nach Kategorie ein (etwa E-Commerce, Marketing oder Finanzen) und sortieren Sie nach Beliebt oder nach Name. Dienste, die Sie bereits nutzen, erscheinen unter Verbunden.
2. Öffnen Sie den Dienst und wählen Sie Konto hinzufügen. Legen Sie fest, wer es nutzen darf (nur Sie oder das ganze Team, wenn Sie Admin sind), und geben Sie dem Konto einen Namen.
3. Verbinden Sie es auf eine der Arten, die der Dienst anbietet:
   - Autorisierung mit einem Klick: Beim Dienst öffnet sich ein Fenster, Sie geben dort den Zugriff frei, und das Fenster schließt sich. Blockiert Ihr Browser das Fenster, nutzen Sie den Autorisierungslink, den die Seite anzeigt.
   - API-Schlüssel: Fügen Sie einen Schlüssel des Dienstes ein.
   - Zugangsdaten eingeben: Füllen Sie die Felder aus, die der Dienst verlangt.
4. Bitten Sie Waka im Web-Chat zum Beispiel: „Prüfe die gestrigen Bestellungen in unserem Shop.“

Bitten Sie Waka im Web-Chat, in Slack, Telegram oder WhatsApp, einen Dienst zu verbinden. Verifizierte interne Slack-Räume nutzen standardmäßig Teamkonten. Aktivierte Slack-Connect-Kanäle nutzen nur als **External** markierte Teamkonten (standardmäßig aus und bei deaktivierter Option **Teamkonten in Slack-Kanälen** nicht verfügbar). Dort lassen sich keine Konten verbinden oder trennen. Andere externe Räume, Räume mit Gästen oder nicht verifizierten Personen haben keinen Zugriff. Im Direktchat fragt Waka Admins bei fehlender Angabe zuerst nach dem Kontotyp. Wer kein Admin ist, wird für ein neues Teamkonto an einen Admin verwiesen und erhält keinen Link. Ist das einzige Konto des gewählten Typs abgelaufen, verbindet Waka es erneut, außer Sie bitten um ein weiteres Konto. Der Anmeldelink gilt eine Stunde und nur für Sie. In Slack-Kanälen mit Antwortprüfung kommt er per Direktnachricht. Öffnen Sie ihn und erlauben Sie den Zugriff. Sind Sie bereits mit Ihrem Konto in der Konsole angemeldet, gelangen Sie direkt zum Dienst. Andernfalls prüfen Sie das Konto und wählen Weiter. Die Karte aktualisiert sich bei Abschluss oder Abbruch. Das verbundene Konto ist sofort nutzbar und Waka setzt Ihre Anfrage fort.

Sie können eine verbundene Drittanbieter-Integration auch aus dem Chat trennen (zum Beispiel „trenne mein Linear-Konto“). Waka bittet Sie immer zuerst um Bestätigung und zeigt dabei den Dienst, den Kontonamen und ob es persönlich oder ein Teamkonto ist. Nur die Person, die gefragt hat, kann bestätigen. Sie können Konten trennen, die Sie verwalten. Team-Admins können jedes Teamkonto trennen. Das Trennen widerruft den Zugriff von Waka beim Dienst. Chat-Apps (WhatsApp, Telegram, iMessage und Slack) werden weiterhin auf der Seite Chat-Apps getrennt.

Einige Dienste brauchen eine beim Dienst registrierte App für die Autorisierung mit einem Klick. Stellt die Bereitstellung eine bereit, zeigen die Einstellungen des Dienstes „Die OAuth-Anwendung dieser Bereitstellung wird verwendet“, und alle können verbinden. Andernfalls, oder um stattdessen die eigene App des Teams zu nutzen, gibt ein Admin deren Client-ID und Secret in den Einstellungen des Dienstes ein, mit der Callback-Adresse, die die Seite anzeigt, und wählt die anzufordernden Berechtigungen. Die Mitglieder autorisieren dann ihre eigenen Konten. Bis dahin sehen Mitglieder „Bitte wenden Sie sich an einen Team-Admin“. Kopieren Sie das vollständige Secret: Ein maskiertes, etwa die Sternchen oder Punkte, die die Konsole eines Dienstes zeigt, wird abgelehnt. Später kann ein Admin Anwendung ersetzen oder Anwendung entfernen wählen. Ohne die App des Teams nutzt der Dienst die App der Bereitstellung oder der Plattform, falls es eine gibt, und braucht sonst diese Einrichtung erneut. In beiden Fällen zeigt jedes Konto, das über die alte App des Teams verbunden wurde (auch die privaten Konten der Mitglieder), „Anmeldung abgelaufen“, bis es erneut verbunden wird.

Füllen Sie alle zusätzlichen App-Einstellungen aus, die der Dienst verlangt. Lassen Sie bei QuickBooks Online „Environment“ auf `production` mit „Production keys“ oder geben Sie `sandbox` mit „Development keys“ ein. Geben Sie bei Listen einen Eintrag pro Zeile ein. Beim Ersetzen einer App geben Sie ihre Secrets erneut ein.

Nutzen Sie in [Teams](channel-teams.md) den privaten Chat für die Anmeldung und für persönliche Konten. In verifizierten internen Kanälen und Gruppenchats können Sie bestehende Teamkonten verwenden. Externe Chats und geplante Aufgaben in Kanälen oder Gruppen haben keinen Zugriff.

## Grenzen

- Dienste, die einen API-Schlüssel oder eingegebene Zugangsdaten brauchen, werden auf der Seite Integrationen verbunden. Ein Chat-Link kann sie nicht hinzufügen.
- Erkennt Waka den Dienst nicht, prüfen Sie den Namen unter Integrationen. Fordern Sie für abgelaufene oder verwendete Links einen neuen an. Geplante Aufgaben senden keine Anmeldelinks.
- Waka nutzt nur Aktionen, die der Dienst anbietet. Ausgehende und destruktive Aktionen fragen standardmäßig nach. Prüfen Sie die [Tool-Berechtigungen pro Konto](connected-accounts.md).
- Läuft eine Änderung in ein Zeitlimit, kann Waka nicht sagen, ob sie stattgefunden hat. Er prüft das Ergebnis, bevor er es erneut versucht.
- API-Schlüssel und Zugangsdaten gehen an den Integrationsanbieter, der die Anmeldung und die Aktionen ausführt. Waka speichert sie nicht.

## Häufige Irrtümer

- „Um aus dem Chat zu verbinden, sende ich Waka mein Passwort oder meinen Schlüssel.“ Der Chat gibt Ihnen nur einen Link: Sie melden sich beim Dienst selbst an, und Schlüssel werden auf der Seite Integrationen eingegeben, nie im Chat.
- „Jeder Dienst im Katalog ist sofort nutzbar.“ Ein Dienst funktioniert erst, nachdem jemand ein Konto dafür verbunden hat.
- „Verbundene Dienste und eigene MCP-Server sind dasselbe.“ Eigene MCP-Server fügen Admins separat hinzu, auf dem Tab Eigene MCP-Server.
