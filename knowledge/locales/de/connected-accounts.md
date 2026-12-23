---
id: connected-accounts
title: Private, geteilte und Teamkonten
summary: Nutzen Sie ein verbundenes Konto allein, teilen Sie es mit ausgewählten Personen oder dem ganzen Team. Pro Dienst sind mehrere benannte Konten möglich, auch per Chat verbunden.
source: 285cd83a5cf9
---

## Überblick

Jedes verbundene Konto gehört zu Ihrem Team. Nutzen können es:

- **Nur ich** (privat). Jedes Mitglied kann eines hinzufügen. Niemand sonst kann es sehen, auch Admins nicht.
- **Ausgewählte Personen** (geteilt). Der Inhaber wählt bis zu 50 Personen, die es in Direktchats und in ihren persönlichen geplanten Aufgaben nutzen können. Andere Mitglieder und Admins sehen es nicht. Der Inhaber kann die Liste jederzeit ändern, und der Zugriff endet sofort.
- **Ganzes Team** (Teamkonto). Alle Mitglieder und geplante Team-Aufgaben können es nutzen. Admins können eines hinzufügen, und jedes Mitglied kann sein eigenes Konto in eines umwandeln.

Private und geteilte Konten verwaltet der Inhaber: Zugriff, Name, Anmeldung und Tool-Berechtigungen. Teamkonten verwalten Admins und die Person, die das Konto hinzugefügt hat, bis ein Admin es erneut verbindet. Ändern Sie, wer ein Konto nutzen kann, bleiben die Tool-Berechtigungen erhalten.

Ein Dienst kann mehrere Konten haben, zum Beispiel zwei Shops. Jedes hat einen Namen mit 1 bis 40 Zeichen, der für diesen Dienst im Team eindeutig ist. Waka wählt anhand des Namens das richtige aus.

## Verfügbarkeit und Voraussetzungen

Unter **Integrationen** sehen Sie auf den Tabs **Alle** und **Verbunden** jeweils eine Karte pro Dienst. Die Karte zeigt die Anzahl der aktiven Teamkonten, geteilten und privaten Konten getrennt an. Öffnen Sie den Dienst, um den Status jedes Kontos zu sehen und zu erfahren, wer es hinzugefügt oder geteilt hat. Die Gruppen **Team**, **Geteilt** und **Privat** zählen auch Konten mit dem Status **Verbindet neu…** oder **Anmeldung abgelaufen** mit.

Ein Teamkonto, das Sie verwalten, können Sie wieder auf **Nur ich** oder **Ausgewählte Personen** umstellen. Es wird dann Ihr eigenes Konto, und die Nutzung in externen Kanälen endet. Sind für das Team externe Berechtigungen aktiviert, können nur Admins auf dem Tab **Zugriff** eines Teamkontos unter Integrationen **In externen Kanälen erlauben** einschalten (standardmäßig aus); freigegebene Konten zeigen das Abzeichen **External**. Ausschalten lässt sich das dort oder im Chat.

## Verwendung

- Nennen Sie das Konto beim Namen, wenn es darauf ankommt: „Poste das auf dem EU-Shop-Konto“.
- Um zu ändern, wer Ihr Konto nutzen kann, öffnen Sie es unter Integrationen und wählen Sie unter **Zugriff** eine Option. Bei **Ausgewählte Personen** suchen Sie nach Name oder E-Mail, wählen Personen aus und speichern, oder bitten Sie Waka im Direktchat, sie hinzuzufügen. Bei **Ganzes Team** bestätigen Sie mit **Mit ganzem Team teilen**. Sie und Admins können das jederzeit ändern.
- Bei einem mit Ihnen geteilten Konto sehen Sie, wem es gehört, und können die Tool-Berechtigungen lesen. **Aus meiner Liste entfernen** oder eine Bitte im Direktchat beendet Ihren Zugriff.
- Passt mehr als ein Konto und ist die Wahl wichtig, fragt Waka, welches er nutzen soll.
- Direktchats können alle drei Arten nutzen. Verifizierte interne Slack-Räume verwenden nur Teamkonten; deaktivieren Admins **Teamkonten in Slack-Kanälen**, nutzen sie stattdessen nur private Konten der fragenden Person. Freigegebene [Slack-Connect-Kanäle](channel-slack.md) nutzen nur Teamkonten mit dem Abzeichen **External** und gar keine, wenn diese Einstellung aus ist. Unverifizierte Räume haben keinen Zugriff.
- Öffnen Sie das Konto unter Integrationen, um es umzubenennen, erneut zu verbinden oder zu trennen. Es funktioniert unter dem neuen Namen weiter. Im Chat können Sie Waka bitten, bis zu 20 von Ihnen verwaltete Konten eines Dienstes umzubenennen oder ein Konto zu trennen. Bestätigen Sie danach. Beim Trennen werden das Konto und seine Daten auf [Websites](sites.md) entfernt.

Findet Waka den Dienst nicht, prüfen Sie den Namen unter Integrationen. Verbinden Sie Konten, die Sie verwalten, dort oder im Chat erneut. Bei anderen Konten sagt Waka Ihnen, wer das tun kann, und sendet keinen Anmeldelink. Ist das einzige Konto des gewählten Typs abgelaufen, verbindet Waka es mit demselben Namen und denselben Zugriffsrechten erneut, außer Sie bitten um ein weiteres Konto. Bei mehreren abgelaufenen Konten geben Sie das gewünschte Konto an. Schließen Sie eine laufende Anmeldung innerhalb einer Stunde ab.

Wenn ein Bericht eine Projekt-ID benötigt, kann Waka vor der Anfrage auf die fehlende Angabe hinweisen. Fehlt eine Berechtigung, wählen Sie ein Konto mit Zugriff oder verbinden Sie eines, das Sie verwalten, unter Integrationen erneut. Sonst hilft der Inhaber oder bei einem Teamkonto ein Admin. Verwendet Ihr Team für diesen Dienst eine eigene Anmelde-App, bitten Sie zuerst einen Teamadmin, die erforderliche Berechtigung unter Integrationen in den Verbindungseinstellungen des Dienstes zu aktivieren.

## Grenzen

- Geteilte Konten funktionieren nie in Slack-Kanälen, Gruppenchats oder geplanten Team-Aufgaben, auch nicht für den Inhaber. Ihre persönlichen geplanten Aufgaben können Ihre eigenen und mit Ihnen geteilte Konten nutzen. Waka prüft das bei jeder Ausführung.
- In internen [Teams](channel-teams.md)-Gruppenchats und Kanälen können Sie verbundene Teamkonten nutzen. Melden Sie sich im privaten Chat an. Externe Chats nutzen nur Konten mit dem Abzeichen **External**, wenn ein Admin das erlaubt. Geplante Gruppen- oder Kanalaufgaben haben keinen Zugriff.
- Waka wechselt nie von selbst zu einer anderen Kontoart. Ist kein Konto der gewünschten Art verfügbar, fragt er, bevor er ein anderes nutzt.
- Öffnen Sie unter **Integrationen** das Konto und dann **Tools**. Suchen Sie ein Tool und ändern Sie eine oder alle Einstellungen. **Standard wiederherstellen** entfernt Anpassungen. Versand, Einladungen und destruktive Aktionen fragen standardmäßig nach. Ein privater Termin kann automatisch laufen, während eine Einladung eine Freigabe erfordert.
- **Aus** sperrt das Tool überall. **Fragen** verlangt auch beim Lesen eine Freigabe. **Auto** erlaubt einzelne Aktionen ohne Nachfrage, auch in geplanten Aufgaben. Sammelaktionen erfordern weiterhin eine Prüfung.
- Fragen Sie im privaten Teams-Chat oder in einem verifizierten internen Chat einer anderen App „Welche Tools darf unser Shopkonto nutzen?“ oder sagen Sie „Sperre Erstattungen für das Shopkonto des Teams“. Ändern kann das nur, wer das Konto verwaltet. Prüfen und bestätigen Sie Änderungen im Chat.
- Wird ein Mitglied aus dem Team entfernt, werden seine privaten und geteilten Konten und sein Zugriff auf Konten anderer entfernt. Wird das Team gelöscht, werden alle seine Konten entfernt.

## Häufige Irrtümer

- „Ein Admin kann mein privates oder geteiltes Konto nutzen.“ Nur Sie und die von Ihnen gewählten Personen können es sehen oder nutzen.
- „Ist mein privates Konto abgelaufen, nutzt Waka stattdessen das Teamkonto.“ Waka wechselt nicht von selbst zu einer anderen Kontoart. Er fragt zuerst.
- „Andere können ein von mir geteiltes Konto ändern.“ Sie können es nur nutzen oder aus ihrer Liste entfernen.
- „Ein Admin kann mein Konto in ein Teamkonto umwandeln.“ Das können nur Sie.
- „Teile ich mein Konto mit dem ganzen Team, gehört es den Admins.“ Sie verwalten es weiterhin, außer ein Admin verbindet es erneut oder macht es zu seinem eigenen.
- „Jedes Mitglied kann ein abgelaufenes Teamkonto reparieren.“ Nur wer es verwaltet, kann es erneut verbinden.
