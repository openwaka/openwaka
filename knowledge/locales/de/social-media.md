---
id: social-media
title: Social-Media-Beiträge
summary: Mitglieder verbinden X, Instagram, LinkedIn, TikTok und mehr unter Integrationen oder im Chat, lesen Ergebnisse und entwerfen, planen oder veröffentlichen Beiträge. Admins trennen Konten.
---

## Überblick

Waka kann über AIsa Social mit den Social-Media-Konten Ihres Teams arbeiten: X, Instagram, Facebook, Threads, LinkedIn, TikTok, YouTube, Pinterest und Google-Unternehmensprofil. Waka liest Ihre Beiträge, Kommentare, Nachrichten und Statistiken und entwirft, plant oder veröffentlicht Beiträge, wenn Sie darum bitten, zum Beispiel „Plane einen Beitrag auf X und LinkedIn für Freitag um 9 Uhr zu unserem Winterschlussverkauf“.

Standardmäßig fragt Waka vor dem Veröffentlichen, Planen, Bearbeiten, Löschen oder Antworten.

Die Tool-Einstellungen eines Kontos sehen Sie, wenn Sie es unter Integrationen öffnen und **Tools** wählen oder Waka fragen. Team-Admins können sie dort ändern oder zurücksetzen, im Chat nach Prüfung der Karte. Aus sperrt die Aktion. Fragen verlangt auch beim Lesen eine Freigabe. Bei Auto fragt Waka vor einer Änderung, wenn sich Ihr Auftrag nicht bestätigen lässt. Änderungen, die nur Admins vornehmen dürfen, erfordern immer eine Kartenfreigabe durch einen Admin. Automatisierungen dürfen nur lesen.

## Verfügbarkeit und Voraussetzungen

AIsa Social funktioniert nur, wenn in Ihrer Installation ein AIsa-Schlüssel eingerichtet ist.

Jedes Vollmitglied des Unternehmens kann ein Konto verbinden, unabhängig von der eigenen Aufgabe: auf der Seite Integrationen, in einem direkten Chat mit Waka (Webchat, Slack-DM, Telegram, WhatsApp oder iMessage) oder in einem internen Slack-Kanal. Slack-Gäste und Personen aus anderen Unternehmen können das nicht. Danach kann jedes Teammitglied es in Chats mit Teamzugriff nutzen, auch in Slack-Kanälen, in denen Team-Konten erlaubt sind. Social-Media-Konten gehören dem Team, und ein Team sieht nie die Konten eines anderen Teams und postet nie mit ihnen.

## Verwendung

- Verbinden: Öffnen Sie die Plattform unter Integrationen und wählen Sie Konto hinzufügen, oder bitten Sie „Verbinde unser Instagram-Konto“. Im Chat zeigt Waka eine Schaltfläche zum Verbinden, die nur für Sie funktioniert, auch in einem Slack-Kanal. Prüfen Sie zuerst, mit welchem Konto Ihr Browser bei der Plattform angemeldet ist, denn genau dieses wird verbunden. Erlauben Sie den Zugriff, dann können Sie die Seite schließen: Meist innerhalb einer Minute nennt Waka das Konto und macht mit Ihrer Anfrage weiter. Das Team kann es sofort nutzen. Waka teilt den anderen Admins mit, wer es verbunden hat, und sie können es mit einem Klick trennen. Wenn ein Konto nicht mehr funktioniert, kann ein Admin es in seinen Einstellungen unter Integrationen neu verbinden oder Waka darum bitten. Wenn Sie X verbinden, bittet X auch um die Berechtigung, Direktnachrichten zu lesen und zu senden, Beiträge zu liken und zu speichern, Konten zu folgen und Antworten auszublenden.
- Sehen, was verbunden ist: „Welche Social-Media-Konten haben wir verbunden?“
- Lesen: „Wie liefen unsere LinkedIn-Beiträge diesen Monat?“ oder „Zeig die neuesten Kommentare unter unserem letzten Instagram-Beitrag“. Lesezugriffe laufen standardmäßig sofort.
- Posten: Beschreiben Sie den Beitrag in einfachen Worten, mit Text, Bildern oder Videos als Links, den Konten und der Uhrzeit. Standardmäßig zeigt Waka eine Freigabe mit den Konten, dem Text, einem Link zu jedem Bild oder Video, einem ersten Kommentar und Plattformoptionen, falls vorhanden, dem Zeitpunkt mit Zeitzone und den höchstmöglichen Kosten. Geben Sie sie frei, um sie auszuführen, oder lehnen Sie ab.
- Sofort veröffentlichen, planen oder als Entwurf speichern: Waka veröffentlicht nur sofort, wenn Sie es sagen, zum Beispiel „Poste es jetzt“. Sonst plant er den Beitrag für die genannte Zeit oder speichert einen Entwurf.
- Bearbeiten, löschen oder antworten: Bitten Sie in einfachen Worten darum, zum Beispiel „Verschiebe den Freitagsbeitrag auf 10 Uhr“ oder „Bedanke dich auf diesen Kommentar“. Standardmäßig bittet Waka jedes Mal um Freigabe. Entfernt eine Bearbeitung den Beitrag aus einzelnen Konten, nennt die Freigabe diese Konten.
- Trennen: Trennen Sie das Konto als Team-Admin in seinen Einstellungen unter Integrationen, oder bitten Sie „Trenne unser TikTok-Konto“. Waka bittet Sie vorher um Bestätigung.

## Grenzen

- Vor dem Posten, Bearbeiten, Löschen, Antworten und anderen Änderungen bittet Waka standardmäßig um Freigabe. Nur die Person, die den Auftrag erteilt hat, kann ihn freigeben. Nur einen gewünschten kostenlosen Entwurf speichert Waka [ohne Karte](approval-modes.md).
- Geben Sie eine geplante Uhrzeit mit Zeitzone an, sonst fragt Waka nach. Die Freigabe zeigt beides; prüfen Sie, ob es so gemeint ist.
- Das Veröffentlichen verbraucht [Guthaben](credits-and-billing.md) Ihres Teams, pro Plattform einen kleinen Betrag. Ein X-Beitrag mit Link kostet mehr. Die Freigabe zeigt den Höchstbetrag, und Entwürfe sind kostenlos. Ein veröffentlichter oder geplanter Beitrag reserviert diesen Betrag, bis er erschienen ist. Danach zahlen Sie nur für die Plattformen, die ihn veröffentlicht haben; wenn Sie ihn abbrechen oder wieder zum Entwurf machen, wird das Guthaben frei. Auch das Löschen eines veröffentlichten X-Beitrags kostet Guthaben. Manche Statistikabfragen kosten jeweils sehr wenig und laufen standardmäßig ohne Freigabe.
- Reicht das Guthaben nicht, veröffentlicht und plant Waka den Beitrag nicht.
- Automatisierungen können Beiträge und Statistiken lesen und Berichte senden, aber nichts posten oder ändern. Automatisierungen mit einem [Skript](event-triggers.md) können sie nicht lesen. Bitten Sie im Chat um Änderungen.
- Im Chat geht der Anmeldelink nur an die Person, die gefragt hat. Nur Team-Admins trennen Konten oder verbinden sie neu: auf der Seite Integrationen, im Direktchat oder in einem internen Slack-Kanal. Auch die Nachricht zu einem neuen Konto hat eine Schaltfläche zum Trennen.
- Wenn geändert werden soll, als welche Facebook-Seite, LinkedIn-Organisation oder welcher Standort im Google-Unternehmensprofil ein verbundenes Konto postet, oder seine Standard-Pinnwand auf Pinterest, sein Standard-Subreddit oder seine Standard-Playlist auf YouTube, betrifft das alle späteren Beiträge. Deshalb kann das nur ein Team-Admin tun.
- In Slack-Connect-Kanälen arbeitet Waka nicht mit Social-Media-Konten, auch nicht für Mitglieder Ihres Teams. Nutzen Sie einen Direktchat oder einen internen Kanal. In Microsoft Teams sind Social-Media-Konten nicht verfügbar.
- Bilder und Videos müssen öffentliche Links auf die Datei selbst sein. Waka kann keine Datei anhängen, die Sie im Chat senden.
- Eine Freigabe muss in eine Chatnachricht passen. Waka kürzt sie nie: Ist eine Änderung zu lang für die Chat-App, gibt Waka Ihnen den Link zum Webchat, um sie dort zu erledigen.
- Das Veröffentlichen kann einen Moment dauern. Bitten Sie Waka danach, den Beitrag zu prüfen, um zu sehen, auf welchen Plattformen er erschienen ist. Läuft eine Anfrage in eine Zeitüberschreitung, kann Waka nicht wissen, ob der Beitrag hinausging; er prüft zuerst und wiederholt ihn nie von sich aus.
- Das Trennen entfernt nur Wakas Zugriff. Veröffentlichte Beiträge bleiben auf der Plattform, und noch geplante Beiträge für dieses Konto erscheinen möglicherweise nicht; prüfen Sie sie vorher.
- Reddit-, Snapchat-, Bluesky- und Telegram-Kanal-Konten lassen sich nicht im Chat verbinden. Waka kann nur das tun, was AIsa Social für die jeweilige Plattform anbietet.

## Häufige Irrtümer

- „Waka postet, sobald ich es erwähne.“ Waka veröffentlicht nur sofort, wenn Sie ausdrücklich darum bitten.
- „Ich gebe Waka mein Social-Media-Passwort.“ Sie melden sich über einen privaten Link bei der Plattform an; Waka sieht das Passwort nie.
- „Nur Admins können ein Konto verbinden.“ Jedes Vollmitglied kann das. Nur trennen können es allein die Admins.
- „Ein Kollege kann meinen Beitrag freigeben.“ Nur die Person, die gefragt hat, kann ihn freigeben.
- „Trennen löscht unsere Beiträge.“ Es entfernt nur Wakas Zugriff. Bereits veröffentlichte Beiträge bleiben auf der Plattform.
