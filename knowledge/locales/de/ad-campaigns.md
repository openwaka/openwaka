---
id: ad-campaigns
title: Werbekampagnen
summary: Mitglieder verbinden Werbekonten bei Meta, Google, TikTok und mehr im Chat, erhalten Berichte und erstellen Kampagnen, pausiert angelegt, mit Freigabe vor jeder Änderung. Admins trennen Konten.
source: 4e2249e5ee56
---

## Überblick

Waka kann über AIsa Ads mit den Werbekonten Ihres Teams arbeiten: Meta (Facebook und Instagram), Google, TikTok, LinkedIn, Pinterest, Reddit und Microsoft Advertising. Waka liest Kampagnen, Anzeigengruppen, Anzeigen, Budgets und Leistungsberichte und erstellt oder ändert sie, wenn Sie darum bitten, zum Beispiel „Erstelle eine Meta-Kampagne für unseren Winterschlussverkauf mit 50 $ pro Tag“.

Nichts, was Geld kosten kann, passiert ohne Ihre Freigabe. Neue Kampagnen, Anzeigengruppen und Anzeigen werden pausiert angelegt, sodass nichts ausgeliefert oder berechnet wird, bis jemand sie aktiviert.

## Verfügbarkeit und Voraussetzungen

AIsa Ads funktioniert nur, wenn in Ihrer Installation ein AIsa-Schlüssel eingerichtet ist. Es wird nicht auf der Seite Integrationen eingerichtet.

Jedes Vollmitglied des Unternehmens kann ein Werbekonto verbinden, auf das es Zugriff hat, unabhängig von der eigenen Aufgabe, in einem direkten Chat mit Waka: im Webchat, in einer Slack-DM, in Telegram, WhatsApp oder iMessage. Gäste in Ihrem Slack-Workspace und Personen aus anderen Unternehmen können das nicht. Danach kann jedes Teammitglied es in Chats mit Teamzugriff nutzen, auch in Slack-Kanälen, in denen Team-Konten erlaubt sind. Werbekonten gehören dem Team, und ein Team sieht oder nutzt nie die Werbekonten eines anderen Teams.

## Verwendung

- Verbinden: Bitten Sie „Verbinde unser Meta-Werbekonto“. Waka schickt Ihnen einen privaten Anmeldelink. Melden Sie sich bei der Werbeplattform an und erlauben Sie den Zugriff; sagen Sie Waka danach, dass Sie fertig sind, damit er die Verbindung bestätigt. Das Team kann das Konto sofort nutzen. Waka teilt den anderen Team-Admins im Webchat und per Slack-DM oder E-Mail mit, wer welches Konto verbunden hat, und sie können es dort mit einem Klick trennen.
- Sehen, was verbunden ist: „Welche Werbekonten haben wir verbunden?“
- Berichte: „Wie liefen unsere Google-Kampagnen letzte Woche?“ Berichte und Abfragen laufen sofort.
- Erstellen oder ändern: Beschreiben Sie in einfachen Worten, was Sie möchten, mit Budget, Zeitraum und Ziel. Waka bereitet die Änderung vor und zeigt eine Freigabe mit Plattform, Werbekonto, Aktion, Budget und Währung, Zeitraum, Status, ob die Auslieferung startet, und allen weiteren Einstellungen, die sie ändert. Geben Sie sie frei, um sie auszuführen, oder lehnen Sie ab.
- Auslieferung starten: Sagen Sie es ausdrücklich, zum Beispiel „Erstelle sie und starte sie gleich“. Sonst legt Waka sie pausiert an, und Sie können später darum bitten, sie zu aktivieren; dafür wird erneut eine Freigabe angefragt.
- Trennen: Bitten Sie als Team-Admin „Trenne unser TikTok-Werbekonto“. Waka bittet Sie vorher um Bestätigung.

## Grenzen

- Jede Änderung fragt die Person, die sie angefordert hat, und nur diese Person kann sie freigeben. Änderungen, die Geld kosten können, etwa eine neue Kampagne, ein höheres Budget oder das Aktivieren der Auslieferung, fragen immer, auch wenn sie klein sind.
- Budgets sind ganze Einheiten der Währung des Werbekontos: 50 bedeutet 50,00 in dieser Währung, nicht Cent. Datumsangaben ohne Zeitzone gelten in der Zeitzone des Werbekontos.
- Automatisierungen können Werbedaten lesen und Berichte senden, aber keine Änderungen vornehmen. Automatisierungen mit einem [Skript](event-triggers.md) können keine Werbedaten lesen. Bitten Sie im Chat um Änderungen.
- Verbinden geht nur in einem direkten Chat, weil der Anmeldelink privat ist. Wenn Ihr Team Slack nutzt und Waka dort nicht prüfen kann, ob Sie Vollmitglied sind, bittet Waka Sie, es später erneut zu versuchen.
- Nur Team-Admins trennen Werbekonten, in einem direkten Chat oder über die Schaltfläche in der Nachricht zu einem neuen Konto. Ebenfalls nur sie können in einem direkten Chat ändern, wer ein Werbekonto oder eine Seite nutzen oder verwalten darf, etwa eine Person einladen oder ein Google-Verwaltungskonto verknüpfen, ein Werbekonto anlegen oder seine Einstellungen, sein Ausgabenlimit, seine Abrechnung oder seine Standard-Conversion-Ziele ändern. Kampagnen, Anzeigengruppen, Anzeigen, Creatives und Zielgruppen können Mitglieder weiterhin ändern, jeweils mit eigener Freigabe.
- In Slack-Connect-Kanälen arbeitet Waka nicht mit Werbung, auch nicht für Mitglieder Ihres Teams. Nutzen Sie einen Direktchat oder einen internen Kanal. In Microsoft Teams ist Werbung nicht verfügbar.
- Eine Freigabe muss in eine Chatnachricht passen. Waka lässt keine Details weg: Hat eine Änderung zu viele für die Chat-App, bittet Waka Sie, sie im Webchat zu prüfen.
- Das Trennen entfernt nur Wakas Zugriff. Kampagnen laufen auf der Werbeplattform weiter; pausieren Sie sie vorher, wenn sie stoppen sollen.
- Wenn eine Änderung in eine Zeitüberschreitung läuft oder die Werbeplattform sie nicht bestätigt, kann Waka nicht wissen, ob sie ausgeführt wurde. Waka prüft den aktuellen Stand, bevor er es erneut versucht, und wiederholt die Änderung nie von sich aus.
- Waka kann nur das tun, was AIsa Ads für die jeweilige Plattform anbietet, und manche Aktionen gibt es nur auf einigen Plattformen.

## Häufige Irrtümer

- „Waka gibt Geld aus, sobald er eine Kampagne erstellt.“ Neue Kampagnen, Anzeigengruppen und Anzeigen starten pausiert, außer Sie haben ausdrücklich darum gebeten, die Auslieferung zu starten.
- „Ich gebe Waka mein Passwort für die Werbeplattform.“ Sie melden sich über einen privaten Link bei der Werbeplattform an; Waka sieht das Passwort nie.
- „Nur ein Admin oder jemand aus dem Marketing kann ein Werbekonto verbinden.“ Jedes Vollmitglied kann das. Was mit dem Konto möglich ist, hängt von Ihrem eigenen Zugriff bei der Werbeplattform ab.
- „Ein Kollege kann meine Budgetänderung freigeben.“ Nur die Person, die gefragt hat, kann sie freigeben.
- „Trennen stoppt meine Anzeigen.“ Es entfernt nur Wakas Zugriff. Pausieren Sie die Kampagnen, auf der Plattform oder indem Sie Waka darum bitten, bevor Sie trennen.
