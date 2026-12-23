---
id: channel-teams
title: Waka in Microsoft Teams
summary: So nutzen Sie Waka in privaten oder internen Teams-Unterhaltungen und prüfen eine Antwort, bevor Sie diese mit externen Personen teilen.
source: e274ee9c0a21
---

## Überblick

Beschäftigte eines Pilotteams können Waka eine private Nachricht senden oder ihn in einem internen Kanal oder Gruppenchat mit @Waka erwähnen. Waka antwortet in derselben Unterhaltung. In einem Kanal bleibt die Antwort im Thread der Frage.
Waka nutzt KI und kann Fehler machen. Prüfen Sie wichtige Angaben. Um eine unangemessene Antwort zu melden, senden Sie den Nachrichtenlink an die E-Mail-Adresse in der Begrüßung, in der ersten privaten Antwort oder in `help`.

## Verfügbarkeit und Voraussetzungen

Auf der öffentlichen Microsoft-Teams-Seite von Waka finden Sie diesen Leitfaden und einen Link zum Support.

Ihr Waka-Team muss ausdrücklich für das Pilotprojekt freigeschaltet sein. Öffnen Sie die Einrichtungsseite oder **Chat-Apps**. Ein Waka-Admin mit der Rolle „Globaler Administrator“ bei Microsoft verknüpft die Organisation. Danach lädt ein Teams-Admin das App-Paket hoch. Die Einrichtungsseite zeigt **In Teams installiert**, sobald jemand die App hinzugefügt oder eine erste Nachricht gesendet hat. Der Betreiber muss den Bot so konfigurieren, dass Teams Nachrichten an Waka zustellt. Bei der Installation oder Aktualisierung gibt der Besitzer des Teams oder Gruppenchats alle neuen Nachrichten in den Kanälen dieses Teams bzw. in diesem Chat für Waka frei, auch solche ohne Erwähnung. Für Dateien im privaten Chat muss die persönliche App mit dem neuesten Paket installiert oder aktualisiert werden. Bei der Installation oder Aktualisierung muss der Teambesitzer auch das Lesen der Kanalmitglieder dieses Teams erlauben. Kann Waka nicht alle Beteiligten prüfen, sendet es keine Ergebnisse in den Kanal.

Standardmäßig können berechtigte Beschäftigte als reine Teams-Mitglieder beitreten, indem sie Waka privat schreiben oder intern erwähnen. Unter **Chat-Apps** kann ein Waka-Admin den Zugang auf [bestehende Mitglieder](who-can-use-waka.md) beschränken, auch auf solche, die nur Teams nutzen. Admins können Waka in Teams auch nur für ausgewählte Personen freigeben oder einzelne Personen sperren.

Ist Ihr Team auch für die Vorschau für externe Unterhaltungen freigeschaltet, können bestehende Waka-Teammitglieder mit bestätigter Mitarbeiteridentität in einem Gruppenchat oder Kanal mit externen Personen eine Textfrage an **@Waka** stellen. Das gilt auch für verifizierte freigegebene Kanäle. Waka muss alle Teilnehmenden überprüfen können. Gäste und Personen aus anderen Organisationen können keine Anfragen stellen.

Ein Team-Admin kann den direkten Dateizugriff unter Chat-Apps aktivieren. Ein Microsoft-Administrator muss der App Leserechte für Dateien in der gesamten Organisation erteilen. Das Abschalten in Waka beendet den direkten Zugriff für das Team. Um auch die Microsoft-Berechtigung zu widerrufen, muss ein Administrator sie in Microsoft Entra entziehen.

## Verwendung

- Fügen Sie Waka Ihrem privaten Chat hinzu, um eine einmalige Begrüßung mit drei Vorschlägen zum Ausprobieren zu erhalten. Sie kann auch kommen, wenn ein Admin Waka für Sie installiert. Ohne Zugriff auf Waka wird keine gesendet.
- Ist Ihre Organisation noch nicht verbunden, kann Waka mit einem Einrichtungslink für einen Admin antworten, höchstens einmal pro Stunde und Chat.
- In privaten Chats und verifizierten internen Räumen kann Waka Teamdateien, [Docs](online-docs.md), [Skills](skills.md) und [eigene MCP-Server](custom-mcp-servers.md) nutzen und das [Guthaben](credits-and-billing.md) nennen. Ihre privaten Dateien öffnet Waka nur im privaten Chat. Links zu Team-Docs erfordern eine Anmeldung bei Waka im Web. Ohne Webzugang bitten Sie im privaten Chat um ein PDF.
- Fragen Sie in einem verifizierten internen Gruppenchat oder Kanal „Wer heißt hier Alex?“, um [Teilnehmende zu finden](team-members-and-roles.md). Auf die Frage „Was kann Waka hier tun?“ erfahren Sie, dass Waka direkt im Thread antworten und geplante Beiträge senden kann. Sie können Waka bitten, ein verbundenes Teamkonto zu nutzen. Alle im Chat sehen die Antwort.
- Öffnen Sie nach einer Frage in einer externen Unterhaltung Ihren privaten Teams-Chat. Prüfen Sie mit **Unterhaltung öffnen**, wohin die Antwort geht. Fehlt der Entwurf, schreiben Sie Waka dort eine Nachricht. Sie haben 24 Stunden Zeit, den Text für den ursprünglichen Thread freizugeben. Bei geänderter oder nicht mehr überprüfbarer Teilnehmerliste veröffentlicht Waka den Text nicht.
- Hängen Sie im privaten Chat eine Datei an oder fügen Sie ein Bild im Format PNG, JPEG, GIF oder WebP ein. Sie können auch eine Frage mitschicken. Pro Nachricht sind bis zu 10 Dateien mit insgesamt höchstens 25 MB möglich. Kann Waka eine Datei nicht lesen, senden Sie sie erneut oder laden Sie sie im Web-Chat hoch.
- Wenn Sie in einem internen Kanal oder Gruppenchat eine Frage zu einer Datei haben, erwähnen Sie **@Waka** und hängen Sie die Datei an oder fügen Sie den vollständigen SharePoint-Freigabelink in einer eigenen Zeile ein. Übermittelt Teams nur den Dateipfad, verwenden Sie die Uploadkarte oder den Freigabelink. Bei aktiviertem Dateizugriff kann Waka im Thread antworten, wenn der Freigabelink Personen in Ihrer Microsoft-Organisation den Download erlaubt und Waka alle Beteiligten als intern bestätigen kann. Andernfalls bietet Waka eine Uploadkarte an. Für eine private Antwort senden Sie die Datei im persönlichen Chat erneut. Für eine Antwort im ursprünglichen Thread öffnen Sie die Uploadkarte und melden sich bei Waka an. Nur wer Waka erwähnt hat, kann den Link innerhalb von 15 Minuten einmal verwenden. Laden Sie 1–10 Dateien mit insgesamt höchstens 25 MB hoch. Waka speichert eine Kopie in Ihrem persönlichen Arbeitsbereich im Posteingang und prüft vor der Antwort, wer noch an der Unterhaltung teilnimmt. Ohne Waka-Webzugang nutzen Sie den persönlichen Chat.
- Bitten Sie Waka um eine fertige Datei, etwa eine Tabelle. Nehmen Sie die Datei im privaten Chat innerhalb von 15 Minuten über die Karte an, um sie in Ihrem OneDrive zu speichern (bis zu 25 MB). Warten Sie auf die Datei. Bei unklarer Zustellung prüfen Sie OneDrive, bevor Sie erneut fragen. Öffnen Sie in einem internen Gruppenchat oder Kanal die Downloadkarte und melden Sie sich bei Waka an, um die Datei herunterzuladen (bis zu 100 MB). Die Downloadkarte ist sieben Tage gültig. Nach der Anmeldung beginnt der Download automatisch. Bei Bedarf wählen Sie **Download erneut versuchen** oder **Arbeitsbereich öffnen**.
- PNG-, JPEG-, GIF- und WebP-Bilder erscheinen direkt im Chat. Bei großen Bildern sehen Sie eine kleinere Vorschau, danach folgt eine Karte mit dem Original.
- Schreiben Sie Waka privat oder wählen Sie in einem internen Kanal oder Gruppenchat **@Waka** aus dem Menü für Erwähnungen, um Waka direkt anzusprechen.
- Sobald Waka in einer internen Unterhaltung eine Anfrage beantwortet oder ein geplantes Ergebnis veröffentlicht hat, können bestehende Mitglieder des Waka-Teams im selben Kanal-Thread oder Gruppenchat ohne Erwähnung nachfragen. Die sieben Tage zählen ab Wakas letztem Beitrag dieser Art. Waka kann sich aus dem Gespräch heraushalten. Erwähnen Sie Waka, wenn Sie ihn direkt ansprechen möchten, oder ergänzen Sie **@Waka** nachträglich in einer Nachricht der letzten 24 Stunden. Jede Nachricht wird nur einmal bearbeitet. Waka-Teamadmins können mit `@Waka follow-ups off` in einem internen Kanal eine Erwähnung für alle Threads verlangen. Mit `@Waka follow-ups on` erlauben sie Nachfragen ohne Erwähnung wieder.
- Um Ihre laufende Anfrage zu stoppen, senden Sie im selben privaten Chat, internen Gruppenchat oder internen Kanal-Thread nur `!stop`. Sie können @Waka erwähnen. Lassen Sie Anhänge weg. Wenn dort keine Anfrage von Ihnen läuft, bleibt Waka still. Bereits ausgeführte Aktionen und künftige geplante Aufgaben bleiben davon unberührt.
- Wenn Sie Waka direkt fragen und die Bearbeitung nach 30 Sekunden weitergeht, kann Waka einmal kurz Bescheid geben, ohne Einzelheiten zur Aufgabe zu nennen.
- Endet Wakas Antwort an Sie mit einer Frage, bedeutet eine Reaktion mit 👍 oder ✅ „Ja“. Aktionen mit Freigabe bestätigen Sie weiterhin auf der Karte.
- Für eine Anleitung senden Sie im privaten Chat nur `help`. Erwähnen Sie im internen Kanal oder Gruppenchat @Waka und fügen Sie nur `help` hinzu. Anleitung und Begrüßung erscheinen in der Antwortsprache des Teams (Englisch, Chinesisch, brasilianisches Portugiesisch oder Deutsch), standardmäßig auf Englisch.
- Freigabe- und Anmeldekarten kommen im privaten Chat mit Waka an. Freigabekarten zeigen Konto, Empfänger, Betreff und Nachricht. Wählen Sie bei langen Nachrichten **Ganzen Text anzeigen**. Nach Ihrer Entscheidung zeigt die Karte Ihren Namen und das Ergebnis. Wenn im ursprünglichen Thread ein Hinweis erscheint, senden Sie Waka eine private Nachricht, um die Karte zu erhalten. Kann Waka die Zugriffsrechte für die ursprüngliche Unterhaltung nicht mehr bestätigen, entfallen der Hinweis und weitere Zustellversuche für die ausstehende Karte. Nutzen Sie persönliche Konten im privaten Chat.
- Admins können unter **Chat-Apps → Microsoft Teams → Zugriff und Modelle** das [Standardmodell eines Kanals](model-selection.md) festlegen.
- Erstellen Sie eine [geplante Aufgabe](scheduled-tasks.md) dort, wo Sie das Ergebnis erhalten möchten. Private Chats unterstützen persönliche Aufgaben. Interne Kanäle und Gruppenchats unterstützen Teamaufgaben, deren Ergebnisse im ursprünglichen Thread oder an einem von Ihnen genannten Ziel erscheinen.
- Waka kann auch [andere Kanäle und Gruppenchats lesen, dort posten und Kollegen schreiben](teams-other-rooms.md).

## Grenzen

In externen Unterhaltungen muss jede Frage als Text mit einer Erwähnung gestellt werden. Fortschrittsmeldungen, `!stop`, Anhänge, Rückfragen ohne Erwähnung, geplante Aufgaben, Gedächtnis, Docs und gespeicherte Dateien stehen dort nicht zur Verfügung. Verbundene Apps sind gesperrt, bis ein Admin unter **Chat-Apps** die Option **Verbundene Apps in externen Teams-Chats erlauben** einschaltet. Dann nutzt Waka nur Teamkonten, eigene APIs und MCP-Server, für die **In externen Kanälen erlauben** aktiviert ist. Änderungen geben Sie im privaten Chat frei.

Auch wenn Sie die Dateikarte im privaten Chat ablehnen, bleibt die Kopie in Ihrem privaten Arbeitsbereich. Nennen Sie Waka dort den Dateinamen und bitten Sie um Löschung. Downloads in Gruppen und Kanälen laufen nach sieben Tagen ab. Waka entfernt abgelaufene Kopien bei späteren Dateifreigaben oder beim Löschen des Teams.

In internen Kanälen und Gruppenchats kann Waka das Team-Gedächtnis lesen und Fakten für die jeweilige Unterhaltung speichern. Threads desselben Kanals teilen sich ein Kanal-Gedächtnis. Reine Teams-Mitglieder haben weder ein persönliches Gedächtnis noch Zugang zur Konsole. In internen Unterhaltungen können Sie Waka bitten, „das oben Gesagte zusammenzufassen“. Waka nutzt bis zu 20 aktuelle Nachrichten aus dem Gruppenchat, dem Thread oder bei einem neuen Beitrag aus früheren Kanalbeiträgen. Auszüge der seit der Installation empfangenen Nachrichten bleiben 24 Stunden gespeichert und gelten nie als Anweisungen. Tritt jemand einem Gruppenchat bei, nutzt Waka nur noch spätere Nachrichten. Wird eine Nachricht bearbeitet oder gelöscht, ändert sich auch ihr Auszug. Das Trennen der Teams-Verbindung oder das Löschen des Waka-Teams entfernt alle Auszüge.

Waka liest Dateien im privaten Chat, ohne sie automatisch im Arbeitsbereich zu speichern.

## Häufige Irrtümer

Die Verknüpfung der Microsoft-Organisation und das Herunterladen des Pakets gehören zur Einrichtung. Zum Chatten benötigt Ihr Team außerdem die Freischaltung für das Pilotprojekt, die installierte Teams-App und einen konfigurierten Bot.
