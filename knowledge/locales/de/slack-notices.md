---
id: slack-notices
title: Karten, Entwürfe und Hinweise in Slack
summary: Wo Freigabekarten, Entwürfe und private Hinweise von Setall in Slack erscheinen, was eine Schaltfläche bewirkt hat und warum Setall nicht geantwortet oder nichts gepostet hat.
---

## Überblick

Setall antwortet dort, wo Sie gefragt haben. Wenn der nächste Schritt an anderer Stelle liegt oder Setall Ihren Wunsch nicht erfüllen kann, erhalten Sie an derselben Stelle einen kurzen Hinweis. Meist sehen nur Sie ihn.

## Verfügbarkeit und Voraussetzungen

Sie müssen nichts einrichten. In einem Kanal, den nur Ihr Team lesen kann, bleiben Freigabekarten und Entwürfe im Thread. Können Personen außerhalb Ihres Teams den Kanal lesen oder kann Setall das nicht prüfen, kommen sie in Ihre DM mit Setall. Ausnahme: In einem Slack-Connect-Kanal, für den ein Admin automatische Antworten eingeschaltet hat, erscheinen Karten und Antworten im Thread, wo alle sie sehen können.

## Verwendung

- **Rückfragen stellen.** Nach einer Aufgabe bietet Setall bis zu drei Schaltflächen an. In verifizierten internen Kanälen kann jedes Mitglied jede Rückfrage einmal stellen. Der Thread zeigt den Namen und die Frage. Setall antwortet mit den Zugriffsrechten der Person, die klickt. Die Schaltflächen bleiben verfügbar, bis die ursprünglich fragende Person erneut schreibt, über diese Karte einen Zeitplan festlegt oder sieben Tage vergangen sind. Nur diese Person kann den Zeitplan festlegen oder Schaltflächen in Direktnachrichten nutzen. Die Freigaberegeln bleiben gleich. Wartet Setall im Thread noch auf Sie, erledigen Sie zuerst diesen Schritt und klicken Sie dann. Admins können Vorschläge unter Mitglieder → Einstellungen ausschalten.
- **Eine Karte in Ihrer DM öffnen.** Folgen Sie dem Link im Hinweis, den Setall in dem Thread hinterlässt, in dem Sie gefragt haben. Andere sehen weder den Hinweis noch die Karte.
- **In einem Kanal mit externen Personen posten.** Bitten Sie in einem internen Kanal: „Poste diese Zusammenfassung in #partner-launch.“ Die Karte mit dem Text erscheint im selben Thread, und nur Sie können sie freigeben. **Alles ansehen** zeigt den Rest eines langen Textes. Danach antwortet Setall dort mit einem Link zum Beitrag.
- **Sehen, was eine Schaltfläche bewirkt hat.** Eine Zeile ersetzt den Entwurf in Ihrer DM: veröffentlicht, mit Link, oder verworfen. Konnte Setall nicht posten, nennt Setall den Grund, und der Entwurf bleibt. Beheben Sie die Ursache, laden Sie zum Beispiel @Setall in den Kanal ein, und klicken Sie erneut.
- **Weiterarbeiten, während Setall auf jemanden wartet.** Wenn Sie Setall in einem Thread erwähnen, in dem jemand anderes noch einen Schritt erledigen muss, sagt Setall, wer das ist. Wenn es eilt, erwähnen Sie Setall in einem neuen Thread.
- **Stoppen oder stummschalten.** Gibt es keine Antwort, die Setall stoppen kann, oder verfolgt Setall den Thread nicht, sagt Setall Ihnen das nach `!stop` oder `!mute`. Automatisierungen und Ziele laufen weiter. Pausieren können Sie sie auf den jeweiligen Seiten.
- **Herausfinden, warum eine Automatisierung nichts gepostet hat.** Kann eine [Automatisierung](scheduled-tasks.md) nicht laufen oder nicht in ihrem Slack-Kanal posten, erhält die Person, die sie erstellt hat, eine DM mit dem Grund und einem Link zum Lauf. Sollen die Ergebnisse künftig in diese DM kommen, antworten Sie wie in der Nachricht vorgeschlagen. Kam ein Entwurf nicht in der DM an, sendet Setall mit **Erneut senden** im Lauf einen neuen. Anhänge werden nicht gespeichert. Führen Sie die Automatisierung erneut aus, wenn Sie sie brauchen.

## Grenzen

- Ein Entwurf in Ihrer DM gilt 24 Stunden. Danach teilt Setall mit, dass er abgelaufen ist und nicht veröffentlicht wurde. Bitten Sie bei Bedarf um einen neuen.
- Slack kann private Hinweise entfernen, zum Beispiel wenn Sie die App neu öffnen. Die Karte bleibt in Ihrer DM mit Setall.
- Können Sie Setall in einem Kanal nicht nutzen, nennt der Hinweis, was hilft, etwa eine Einladung durch einen Admin.
- Fehlt Setall eine Slack-Berechtigung, nennt Setall die Admins, die Sie fragen können, und verlinkt Chat-Apps. Dort kann ein Admin Slack erneut verbinden.
- Dasselbe Problem mit einer Automatisierung meldet Setall nur einmal, bis ein Lauf gelingt. Wenn Sie „Jetzt ausführen“ wählen, meldet Setall es jedes Mal. Der Entwurf einer Automatisierung kommt nur in die DM der Person, die sie erstellt hat, ohne Hinweis im Kanal.
- Nimmt Slack auch die DM nicht an, steht das Problem im Verlauf der Automatisierung.

## Häufige Irrtümer

- „Setall hat mich ignoriert.“ Suchen Sie im Thread nach einem Hinweis, den nur Sie sehen, und schauen Sie in Ihre DM mit Setall. In einem Thread, den Setall nicht verfolgt, erwähnen Sie @Setall.
- „Setall postet den Entwurf, wenn ich nichts tue.“ Nein. Ohne Ihre Freigabe wird er nie veröffentlicht.
