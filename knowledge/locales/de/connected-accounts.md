---
id: connected-accounts
title: Private Konten und Teamkonten
summary: Verbundene Konten sind privat für ein Mitglied oder mit dem Team geteilt. Ein Dienst kann mehrere benannte Konten haben, und Sie können sie im Chat verbinden oder trennen.
source: d667b883eb50
---

## Überblick

Jedes verbundene Konto gehört zu Ihrem Team und ist entweder privat oder geteilt:

- Private Konten. Jedes Mitglied kann eines hinzufügen. Nur dieses Mitglied kann es nutzen, und nur dieses Mitglied kann es erneut verbinden, umbenennen oder trennen. Niemand sonst im Team kann es sehen, auch Admins nicht.
- Teamkonten. Nur Admins können sie hinzufügen. Alle Mitglieder können sie nutzen, ebenso geplante Team-Aufgaben. Nur Admins verbinden sie erneut, benennen sie um oder trennen sie.

Ein Dienst kann mehrere Konten haben, zum Beispiel zwei Shops. Jedes hat einen Namen mit 1 bis 40 Zeichen, der für diesen Dienst im Team eindeutig ist, über private Konten und Teamkonten hinweg. Waka wählt anhand des Namens das richtige aus.

## Verfügbarkeit und Voraussetzungen

Konten werden auf der Seite Integrationen der Web-Konsole verwaltet, in der Liste Konten jedes Dienstes. Die Liste zeigt für jedes Konto den Geltungsbereich, wer es hinzugefügt hat und seinen Status: Aktiv, Verbindung wird erneuert oder Anmeldung abgelaufen.

Admins können ein Konto, das sie sehen können, auch zwischen privat und Team umstellen: Ein Admin kann sein eigenes privates Konto in ein Teamkonto umwandeln oder ein Teamkonto in sein eigenes privates Konto (beim Wechsel zu privat wird der Zugriff für externe Kanäle automatisch ausgeschaltet). Ein Admin kann das private Konto eines anderen Mitglieds nicht umwandeln, weil Admins es nicht sehen können. Um denselben Dienst mit dem Team zu teilen, fügt ein Admin ein eigenes Teamkonto hinzu. Sind für das Team externe Slack-Connect-Berechtigungen aktiviert, können Admins auf dem Tab **Zugriff** eines Teamkontos unter Integrationen **In externen Kanälen erlauben** einschalten (standardmäßig aus); freigegebene Konten zeigen das Abzeichen **External**.

## Verwendung

- Nennen Sie das Konto beim Namen, wenn es darauf ankommt: „Poste das auf dem EU-Shop-Konto“.
- Waka nutzt Ihre privaten Konten für Ihre eigene Arbeit und Teamkonten für gemeinsame Arbeit. Passt mehr als ein Konto und ist die Wahl wichtig, fragt Waka, welches er nutzen soll.
- Direktchats können persönliche Konten und Teamkonten nutzen. Verifizierte interne Slack-Räume verwenden standardmäßig nur Teamkonten; deaktivieren Admins **Teamkonten in Slack-Kanälen** unter Chat-Apps, sind in verifizierten internen Räumen nur persönliche Konten der fragenden Person verfügbar. Freigegebene [Slack-Connect-Kanäle](channel-slack.md) nutzen standardmäßig keine verbundenen Konten; sie können nur Teamkonten verwenden, für die ein Admin **In externen Kanälen erlauben** eingeschaltet hat, und das Deaktivieren von **Teamkonten in Slack-Kanälen** sperrt diese Konten dort ebenfalls. Externe Kanäle, externe Teilnehmende und Teamaufgaben nutzen niemals persönliche Konten. Unverifizierte Räume haben keinen Zugriff.
- In [Teams](channel-teams.md) nutzen interne Kanäle und Gruppenchats standardmäßig Teamkonten. Deaktiviert ein Admin dies, stehen dort nur die Konten der anfragenden Person zur Verfügung. Externe Kanäle brauchen Teamzugriff und ein extern freigegebenes Konto.
- In Slack und Microsoft Teams können Sie Kontostände und Rechnungen abfragen. Nutzen Sie den Waka-Webchat für Zahlungen, Überweisungen, Abbuchungen, Erstattungen, Auszahlungen, Kartenausstellung und Kryptotausch.
- Zum Umbenennen, erneuten Verbinden oder Trennen öffnen Sie das Konto auf der Seite Integrationen. Sie können Waka auch im Chat bitten, ein Drittanbieter-Konto zu trennen (Waka bittet Sie zuerst um Bestätigung. Mitglieder trennen ihre eigenen privaten Konten, Admins trennen Teamkonten). Das Trennen widerruft den Zugriff und entfernt das Konto. Um es wieder zu nutzen, fügen Sie es erneut hinzu. Beim Umbenennen funktioniert das Konto unter dem neuen Namen weiter.

Ist die Anmeldung eines Kontos abgelaufen, sendet Waka Ihnen im Chat einen Link, um es erneut zu verbinden, oder Sie verbinden es auf der Seite Integrationen erneut. Sie verbinden Ihre eigenen privaten Konten erneut, ein Admin verbindet Teamkonten erneut. Das Konto behält seinen Namen und seinen Geltungsbereich. Läuft bereits eine Anmeldung, beenden Sie diese, statt eine neue zu beginnen. Eine unvollendete Anmeldung wird nach einer Stunde verworfen.

## Grenzen

- Geplante Team-Aufgaben nutzen nur Teamkonten, nie das private Konto einer Person. Ihre persönlichen geplanten Aufgaben können Ihre privaten Konten nutzen.
- Waka wechselt nie von selbst zu einer anderen Kontoart. Ist kein Konto der gewünschten Art verfügbar, fragt er, bevor er ein anderes nutzt.
- Ausgehende Aktionen (etwa E-Mails senden oder jemanden einladen) und Aktionen, die der Dienst als zerstörerisch kennzeichnet, warten auf Ihre Freigabe, egal welches Konto sie ausführt.
- Wird ein Mitglied aus dem Team entfernt, werden seine privaten Konten entfernt. Wird das Team gelöscht, werden alle seine Konten entfernt.

## Häufige Irrtümer

- „Ein Admin kann mein privates Konto nutzen.“ Private Konten sind nur für das Mitglied sichtbar und nutzbar, das sie hinzugefügt hat.
- „Ist mein privates Konto abgelaufen, nutzt Waka stattdessen das Teamkonto.“ Waka wechselt nicht von selbst zu einer anderen Kontoart. Er fragt zuerst.
- „Ein Admin kann mein privates Konto in ein Teamkonto umwandeln.“ Admins können die privaten Konten anderer Mitglieder nicht sehen und daher nicht umwandeln. Stattdessen fügt ein Admin ein eigenes Teamkonto hinzu.
- „Ein Mitglied kann ein abgelaufenes Teamkonto reparieren.“ Nur Admins können Teamkonten erneut verbinden. Mitglieder sehen „Nur ein Admin kann Teamverbindungen verwalten.“
