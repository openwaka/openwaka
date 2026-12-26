---
id: social-media
title: Social-Media-Beiträge
summary: Team-Admins verbinden X, Instagram, LinkedIn, TikTok und mehr im Chat; Mitglieder lesen Ergebnisse und entwerfen, planen oder veröffentlichen Beiträge, mit Freigabe vor jedem Versand.
source: db65269d36a0
---

## Überblick

Waka kann über AIsa Social mit den Social-Media-Konten Ihres Teams arbeiten: X, Instagram, Facebook, Threads, LinkedIn, TikTok, YouTube, Pinterest und Google-Unternehmensprofil. Waka liest Ihre Beiträge, Kommentare, Nachrichten und Statistiken und entwirft, plant oder veröffentlicht Beiträge, wenn Sie darum bitten, zum Beispiel „Plane einen Beitrag auf X und LinkedIn für Freitag um 9 Uhr zu unserem Winterschlussverkauf“.

Nichts geht ohne Ihre Freigabe hinaus. Bevor Waka veröffentlicht, plant, bearbeitet, löscht oder antwortet, zeigt er Ihnen, was gepostet wird, auf welchen Konten und wann.

## Verfügbarkeit und Voraussetzungen

AIsa Social funktioniert nur, wenn in Ihrer Installation ein AIsa-Schlüssel eingerichtet ist. Es wird nicht auf der Seite Integrationen eingerichtet.

Ein Team-Admin verbindet jedes Konto einmal, in einem direkten Chat mit Waka (Webchat, Slack-DM, Telegram, WhatsApp oder iMessage) oder in einem internen Slack-Kanal. Danach kann jedes Teammitglied es in Chats mit Teamzugriff nutzen, auch in Slack-Kanälen, in denen Team-Konten erlaubt sind. Social-Media-Konten gehören dem Team, und ein Team sieht nie die Konten eines anderen Teams und postet nie mit ihnen.

## Verwendung

- Verbinden: Bitten Sie als Team-Admin „Verbinde unser Instagram-Konto“. Waka zeigt eine Schaltfläche zum Verbinden, die nur für Sie funktioniert, auch in einem Slack-Kanal. Prüfen Sie zuerst, mit welchem Konto Ihr Browser bei der Plattform angemeldet ist, denn genau dieses wird verbunden. Erlauben Sie den Zugriff, dann können Sie die Seite schließen: Meist innerhalb einer Minute nennt Waka das Konto und macht mit Ihrer Anfrage weiter. Wenn ein Konto nicht mehr funktioniert, bitten Sie Waka, es neu zu verbinden.
- Sehen, was verbunden ist: „Welche Social-Media-Konten haben wir verbunden?“
- Lesen: „Wie liefen unsere LinkedIn-Beiträge diesen Monat?“ oder „Zeig die neuesten Kommentare unter unserem letzten Instagram-Beitrag“. Lesezugriffe laufen sofort.
- Posten: Beschreiben Sie den Beitrag in einfachen Worten, mit Text, Bildern oder Videos als Links, den Konten und der Uhrzeit. Waka zeigt eine Freigabe mit den Konten, dem Text, einem Link zu jedem Bild oder Video, einem ersten Kommentar und Plattformoptionen, falls vorhanden, dem Zeitpunkt mit Zeitzone und den höchstmöglichen Kosten. Geben Sie sie frei, um sie auszuführen, oder lehnen Sie ab.
- Sofort veröffentlichen, planen oder als Entwurf speichern: Waka veröffentlicht nur sofort, wenn Sie es sagen, zum Beispiel „Poste es jetzt“. Sonst plant er den Beitrag für die genannte Zeit oder speichert einen Entwurf.
- Bearbeiten, löschen oder antworten: Bitten Sie in einfachen Worten darum, zum Beispiel „Verschiebe den Freitagsbeitrag auf 10 Uhr“ oder „Bedanke dich auf diesen Kommentar“. Jede Aktion fragt nach einer Freigabe. Entfernt eine Bearbeitung den Beitrag aus einzelnen Konten, nennt die Freigabe diese Konten.
- Trennen: Bitten Sie als Team-Admin „Trenne unser TikTok-Konto“. Waka bittet Sie vorher um Bestätigung.

## Grenzen

- Jeder Beitrag, jede Bearbeitung, Löschung, Antwort oder andere Änderung fragt die Person, die sie angefordert hat, und nur diese Person kann sie freigeben, auch bei einem Entwurf. Im Modus [Autonom](approval-modes.md) speichert Waka einen gewünschten Entwurf ohne Freigabe.
- Geben Sie eine geplante Uhrzeit mit Zeitzone an, sonst fragt Waka nach. Die Freigabe zeigt beides; prüfen Sie, ob es so gemeint ist.
- Das Veröffentlichen verbraucht [Guthaben](credits-and-billing.md) Ihres Teams, pro Plattform einen kleinen Betrag. Ein X-Beitrag mit Link kostet mehr. Die Freigabe zeigt den Höchstbetrag, und Entwürfe sind kostenlos. Ein veröffentlichter oder geplanter Beitrag reserviert diesen Betrag, bis er erschienen ist. Danach zahlen Sie nur für die Plattformen, die ihn veröffentlicht haben; wenn Sie ihn abbrechen oder wieder zum Entwurf machen, wird das Guthaben frei. Auch das Löschen eines veröffentlichten X-Beitrags kostet Guthaben. Manche Statistikabfragen kosten jeweils sehr wenig und laufen ohne Freigabe.
- Reicht das Guthaben nicht, veröffentlicht und plant Waka den Beitrag nicht.
- Automatisierungen können Beiträge und Statistiken lesen und Berichte senden, aber nichts posten oder ändern. Automatisierungen mit einem [Skript](event-triggers.md) können sie nicht lesen. Bitten Sie im Chat um Änderungen.
- Nur Team-Admins verbinden oder trennen Konten. Der Anmeldelink geht nur an den Admin, der gefragt hat. Trennen geht nur in einem direkten Chat.
- Wenn geändert werden soll, als welche Facebook-Seite, LinkedIn-Organisation oder welcher Standort im Google-Unternehmensprofil ein verbundenes Konto postet, oder seine Standard-Pinnwand auf Pinterest, sein Standard-Subreddit oder seine Standard-Playlist auf YouTube, betrifft das alle späteren Beiträge. Deshalb kann das nur ein Team-Admin in einem direkten Chat.
- In Slack-Connect-Kanälen arbeitet Waka nicht mit Social-Media-Konten, auch nicht für Mitglieder Ihres Teams. Nutzen Sie einen Direktchat oder einen internen Kanal. In Microsoft Teams sind Social-Media-Konten nicht verfügbar.
- Bilder und Videos müssen öffentliche Links auf die Datei selbst sein. Waka kann keine Datei anhängen, die Sie im Chat senden.
- Eine Freigabe muss in eine Chatnachricht passen. Waka kürzt sie nie: Ist eine Änderung zu lang für die Chat-App, gibt Waka Ihnen den Link zum Webchat, um sie dort zu erledigen.
- Das Veröffentlichen kann einen Moment dauern. Bitten Sie Waka danach, den Beitrag zu prüfen, um zu sehen, auf welchen Plattformen er erschienen ist. Läuft eine Anfrage in eine Zeitüberschreitung, kann Waka nicht wissen, ob der Beitrag hinausging; er prüft zuerst und wiederholt ihn nie von sich aus.
- Das Trennen entfernt nur Wakas Zugriff. Veröffentlichte Beiträge bleiben auf der Plattform, und noch geplante Beiträge für dieses Konto erscheinen möglicherweise nicht; prüfen Sie sie vorher.
- Reddit-, Snapchat-, Bluesky- und Telegram-Kanal-Konten lassen sich nicht im Chat verbinden. Waka kann nur das tun, was AIsa Social für die jeweilige Plattform anbietet.

## Häufige Irrtümer

- „Waka postet, sobald ich es erwähne.“ Nichts geht hinaus, bevor Sie es freigeben, und Waka veröffentlicht nur sofort, wenn Sie darum gebeten haben.
- „Ich gebe Waka mein Social-Media-Passwort.“ Sie melden sich über einen privaten Link bei der Plattform an; Waka sieht das Passwort nie.
- „Jedes Mitglied kann ein Konto verbinden.“ Nur Team-Admins können das; Mitglieder nutzen die Konten, die das Team verbunden hat.
- „Ein Kollege kann meinen Beitrag freigeben.“ Nur die Person, die gefragt hat, kann ihn freigeben.
- „Trennen löscht unsere Beiträge.“ Es entfernt nur Wakas Zugriff. Bereits veröffentlichte Beiträge bleiben auf der Plattform.
