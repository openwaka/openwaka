---
id: ad-campaigns
title: Werbekampagnen
summary: Mitglieder verbinden Werbekonten bei Meta, Google, TikTok und mehr unter Integrationen oder im Chat, erhalten Berichte und erstellen Kampagnen, pausiert angelegt. Admins trennen Konten.
---

## Überblick

Waka kann über AIsa Ads mit den Werbekonten Ihres Teams arbeiten: Meta (Facebook und Instagram), Google, TikTok, LinkedIn, Pinterest, Reddit und Microsoft Advertising. Waka liest Kampagnen, Anzeigengruppen, Anzeigen, Budgets und Leistungsberichte und erstellt oder ändert sie, wenn Sie darum bitten, zum Beispiel „Erstelle eine Meta-Kampagne für unseren Winterschlussverkauf mit 50 $ pro Tag“.

Standardmäßig fragt Waka vor Änderungen, die Geld kosten können. Neue Kampagnen, Anzeigengruppen und Anzeigen werden pausiert angelegt, sodass nichts ausgeliefert oder berechnet wird, bis jemand sie aktiviert.

Zwei integrierte [Skills](skills.md) arbeiten außerdem rein lesend mit verbundenen Meta- oder Google-Werbekonten (oder geteilten Tabellen): Wochen- oder Monatsberichte für Kunden und Briefings für die nächsten Werbemittel Ihres Design-Teams. Sie sprechen nur Empfehlungen aus; Live-Änderungen erfordern weiterhin Ihre Freigabe.

Die Tool-Einstellungen eines Kontos sehen Sie, wenn Sie es unter Integrationen öffnen und **Tools** wählen oder Waka fragen. Team-Admins können sie dort ändern oder zurücksetzen, im Chat nach Prüfung der Karte. Aus sperrt die Aktion. Fragen verlangt auch beim Lesen eine Freigabe. Bei Auto fragt Waka vor einer Änderung, wenn sich Ihr Auftrag nicht bestätigen lässt. Änderungen, die nur Admins vornehmen dürfen, erfordern immer eine Kartenfreigabe durch einen Admin. Automatisierungen dürfen nur lesen.

## Verfügbarkeit und Voraussetzungen

AIsa Ads funktioniert nur, wenn in Ihrer Installation ein AIsa-Schlüssel eingerichtet ist.

Jedes Vollmitglied des Unternehmens kann ein Werbekonto verbinden, auf das es Zugriff hat, unabhängig von der eigenen Aufgabe: auf der Seite Integrationen, in einem direkten Chat mit Waka (Webchat, Slack-DM, Telegram, WhatsApp oder iMessage) oder in einem internen Slack-Kanal. Gäste in Ihrem Slack-Workspace und Personen aus anderen Unternehmen können das nicht. Danach kann jedes Teammitglied es in Chats mit Teamzugriff nutzen, auch in Slack-Kanälen, in denen Team-Konten erlaubt sind. Werbekonten gehören dem Team, und ein Team sieht oder nutzt nie die Werbekonten eines anderen Teams.

## Verwendung

- Verbinden: Öffnen Sie die Plattform unter Integrationen und wählen Sie Konto hinzufügen, oder bitten Sie „Verbinde unser Meta-Werbekonto“. Im Chat zeigt Waka eine Schaltfläche zum Verbinden, die nur für Sie funktioniert, auch in einem Slack-Kanal. Prüfen Sie zuerst, mit welchem Konto Ihr Browser bei der Werbeplattform angemeldet ist, denn genau dieses wird verbunden. Erlauben Sie den Zugriff, dann können Sie die Seite schließen: Meist innerhalb einer Minute bestätigt Waka die Verbindung und macht mit Ihrer Anfrage weiter. Das Team kann das Konto sofort nutzen. Waka teilt den anderen Team-Admins im Webchat und per Slack-DM oder E-Mail mit, wer welches Konto verbunden hat, und sie können es dort mit einem Klick trennen.
- Sehen, was verbunden ist: „Welche Werbekonten haben wir verbunden?“
- Berichte: „Wie liefen unsere Google-Kampagnen letzte Woche?“ Berichte und Abfragen laufen standardmäßig sofort.
- Erstellen oder ändern: Beschreiben Sie in einfachen Worten, was Sie möchten, mit Budget, Zeitraum und Ziel. Standardmäßig bereitet Waka die Änderung vor und zeigt eine Freigabe mit Plattform, Werbekonto, Aktion, Budget und Währung, Zeitraum, Status, ob die Auslieferung startet, und allen weiteren Einstellungen, die sie ändert. Geben Sie sie frei, um sie auszuführen, oder lehnen Sie ab.
- Auslieferung starten: Sagen Sie es ausdrücklich, zum Beispiel „Erstelle sie und starte sie gleich“. Sonst legt Waka sie pausiert an, und Sie können später darum bitten, sie zu aktivieren; dafür wird standardmäßig erneut eine Freigabe angefragt.
- Trennen: Trennen Sie das Konto als Team-Admin in seinen Einstellungen unter Integrationen, oder bitten Sie „Trenne unser TikTok-Werbekonto“. Waka bittet Sie vorher um Bestätigung.

## Grenzen

- Nur die Person, die eine Änderung angefordert hat, kann sie freigeben. Änderungen, die Geld kosten können, etwa eine neue Kampagne, ein höheres Budget oder das Aktivieren der Auslieferung, fragen standardmäßig, auch wenn sie klein sind. Nur gewünschte neue Creatives, Bilder, Videos, Labels oder Listen ausgeschlossener Keywords legt Waka [ohne Karte](approval-modes.md) an, weil noch keine Anzeige sie nutzt.
- Budgets sind ganze Einheiten der Währung des Werbekontos: 50 bedeutet 50,00 in dieser Währung, nicht Cent. Datumsangaben ohne Zeitzone gelten in der Zeitzone des Werbekontos.
- Automatisierungen können Werbedaten lesen und Berichte senden, aber keine Änderungen vornehmen. Automatisierungen mit einem [Skript](event-triggers.md) können keine Werbedaten lesen. Bitten Sie im Chat um Änderungen.
- Im Chat erhält den Anmeldelink nur die Person, die gefragt hat. Wenn Ihr Team Slack nutzt und Waka dort nicht prüfen kann, ob Sie Vollmitglied sind, bittet Waka Sie, es später erneut zu versuchen.
- Nur Team-Admins trennen Werbekonten: auf der Seite Integrationen, im Direktchat, in einem internen Slack-Kanal oder über die Schaltfläche in der Nachricht zu einem neuen Konto. Nur sie können ändern, wer ein Werbekonto oder eine Seite nutzen oder verwalten darf (etwa eine Person einladen oder ein Google-Verwaltungskonto verknüpfen), oder ein Werbekonto anlegen sowie Einstellungen, Ausgabenlimit, Abrechnung oder Standard-Conversion-Ziele ändern. Kampagnen, Anzeigengruppen, Anzeigen, Creatives und Zielgruppen können Mitglieder weiterhin ändern, bei Bedarf mit eigener Freigabe.
- In Slack-Connect-Kanälen arbeitet Waka nicht mit Werbung, auch nicht für Mitglieder Ihres Teams. Nutzen Sie einen Direktchat oder einen internen Kanal. In Microsoft Teams ist Werbung nicht verfügbar.
- Eine Freigabe muss in eine Chatnachricht passen. Waka lässt keine Details weg: Hat eine Änderung zu viele für die Chat-App, gibt Waka Ihnen den Link zum Webchat, um sie dort zu erledigen.
- Das Trennen entfernt nur Wakas Zugriff. Kampagnen laufen auf der Werbeplattform weiter; pausieren Sie sie vorher, wenn sie stoppen sollen.
- Wenn eine Änderung in eine Zeitüberschreitung läuft oder die Werbeplattform sie nicht bestätigt, kann Waka nicht wissen, ob sie ausgeführt wurde. Waka prüft den aktuellen Stand, bevor er es erneut versucht, und wiederholt die Änderung nie von sich aus.
- Waka kann nur das tun, was AIsa Ads für die jeweilige Plattform anbietet, und manche Aktionen gibt es nur auf einigen Plattformen.

## Häufige Irrtümer

- „Waka gibt Geld aus, sobald er eine Kampagne erstellt.“ Neue Kampagnen, Anzeigengruppen und Anzeigen starten pausiert, außer Sie haben ausdrücklich darum gebeten, die Auslieferung zu starten.
- „Ich gebe Waka mein Passwort für die Werbeplattform.“ Sie melden sich über einen privaten Link bei der Werbeplattform an; Waka sieht das Passwort nie.
- „Nur ein Admin oder jemand aus dem Marketing kann ein Werbekonto verbinden.“ Jedes Vollmitglied kann das. Was mit dem Konto möglich ist, hängt von Ihrem eigenen Zugriff bei der Werbeplattform ab.
- „Ein Kollege kann meine Budgetänderung freigeben.“ Nur die Person, die gefragt hat, kann sie freigeben.
- „Trennen stoppt meine Anzeigen.“ Es entfernt nur Wakas Zugriff. Pausieren Sie die Kampagnen, auf der Plattform oder indem Sie Waka darum bitten, bevor Sie trennen.
