---
id: getting-started
title: Erste Schritte
summary: Von der Registrierung zum ersten Ergebnis: anmelden, ein Team erstellen oder beitreten, in der Konsole oder einer verknüpften Chat-App chatten, bei Bedarf einen Dienst verbinden und Waka etwas fragen.
source: ee775f2db86d
---

## Überblick

Waka ist ein KI-Kollege, den Sie in der Web-Konsole und, sobald eingerichtet, in WhatsApp, Telegram, iMessage und Slack erreichen. Dieser Artikel führt Sie von Ihrer ersten Anmeldung bis zu Ihrem ersten Ergebnis.

## Verfügbarkeit und Voraussetzungen

- Sie brauchen eine E-Mail-Adresse. Im gehosteten Dienst registrieren Sie sich auf openwaka.com. Betreibt Ihre Organisation eine eigene Waka-Installation, verwenden Sie die Adresse, die Ihr Admin Ihnen nennt.
- Auf openwaka.com sind Slack, verbundene Dienste, Live-Webdaten und die Abrechnung eingerichtet. Welche anderen Chat-Apps Sie verknüpfen können, zeigt die Seite Chat-Apps. Bei einer eigenen Installation entscheidet deren Admin, was davon verfügbar ist. Alles, was nicht eingerichtet ist, erscheint in der Konsole als nicht eingerichtet.
- Alles, was Sie tun, geschieht innerhalb eines Teams. Ihre Chats, Team-Dateien, Verbindungen und Ihr Guthaben gehören zu dem Team, in dem Sie arbeiten.

## Verwendung

Sie möchten in Slack starten? Klicken Sie auf der Slack-Seite von Waka auf „Zu Slack hinzufügen“ und geben Sie die App in Slack frei. Ein Konto brauchen Sie vorher nicht: Waka meldet Sie mit Ihrer Slack-E-Mail-Adresse an, richtet ein Team mit dem Namen Ihres Workspaces ein und verbindet Slack in einem Schritt. Verwalten Sie genau ein Team ohne Slack, nutzt Waka dieses Team. Senden Sie Waka danach eine Direktnachricht.

1. Melden Sie sich an. Geben Sie auf der Anmeldeseite entweder Ihre E-Mail-Adresse und ein Passwort ein (wählen Sie beim ersten Mal Konto erstellen; Passwörter haben mindestens 12 Zeichen), oder geben Sie, wo die Anmeldung per E-Mail verfügbar ist, Ihre E-Mail-Adresse ein und tippen Sie den 6-stelligen Code ein, den Sie per E-Mail erhalten. Möglicherweise sehen Sie auch Mit Google fortfahren, Mit Slack fortfahren, Mit Microsoft Teams fortfahren oder Mit AIsa fortfahren. Die Anmeldung mit Slack oder Teams nimmt vollwertige Mitglieder eines verbundenen Workspaces oder einer verbundenen Organisation auch in deren Team auf.
2. Team erstellen oder beitreten. Wenn Ihnen jemand eine Einladung oder einen Einladungslink für ein Team geschickt hat, öffnen Sie ihn zuerst: Sie melden sich auf dieser Seite an und landen direkt in diesem Team. Andernfalls geben Sie Ihrem Team einen Namen. Auf einer Installation ohne Slack wählen Sie auch, wo Sie mit Waka sprechen: Ihr eigenes WhatsApp, Telegram oder iMessage, oder vorerst nur im Web. Sie werden Admin des Teams. Wenn Sie sich über einen Link angemeldet haben, den Waka Ihnen geschickt hat, etwa den Link in einem noch nicht verknüpften Telegram-Chat, erstellt Waka stattdessen ein Team namens Default und öffnet diesen Link. Wo Ihre Installation mehrere Teams erlaubt (openwaka.com tut das), können Sie später im Team-Menü oben in der Seitenleiste mit Team erstellen weitere anlegen. Eine Installation, die Ihre Organisation betreibt, hat standardmäßig ein Team: Das erste Konto erstellt es, alle anderen treten per Einladung, Einladungslink oder, wenn berechtigt, über die Anmeldung mit Slack oder Teams bei.
3. Richten Sie Ihr Team ein. Ein neues Team öffnet sich auf einer Einrichtungsseite mit drei Schritten: Waka zu Slack oder, im [Pilotprogramm](channel-teams.md), zu Microsoft Teams hinzufügen, ein Tool verbinden und Kolleginnen und Kollegen einladen. Jeder Schritt zeigt, was er bringt, etwa ein Start-Guthaben. Ohne beide verknüpft der erste Schritt stattdessen die gewählte Chat-App. Für den Tool-Schritt brauchen Sie ein aktives Konto, das Sie nutzen dürfen, oder einen aktivierten eigenen MCP-Server; abgelaufene Konten und nicht abgeschlossene Anmeldungen zählen nicht. Manche Installationen verlangen die ersten beiden Schritte: Dort bleiben Chat, Geplante Aufgaben, Docs, Skills, Mitglieder und persönliche Chat-Apps für die Admins eines neuen Teams gesperrt, bis beide erledigt sind. Kolleginnen und Kollegen sind davon nicht betroffen. Sonst ist jeder Schritt optional. Unter den Schritten sendet Waka machen lassen Ihren Text als einmalige Aufgabe: Das Ergebnis kommt in Ihrer verknüpften Chat-App oder im Web-Chat an.
4. Laden Sie Ihr Team ein (Admins). Wählen Sie auf der Seite Mitglieder Personen einladen, um per E-Mail einzuladen oder den Einladungslink des Teams zu teilen.
5. Beginnen Sie zu chatten. Die Seite Chat öffnet sich nach der Einrichtung und bei jeder Anmeldung. In einer neuen Unterhaltung beginnt Waka mit einer kurzen Vorstellung und ein paar Dingen, die er für Ihr Team tun kann.
6. Optional: Nutzen Sie eine Chat-App. Verknüpfen Sie unter Chat-Apps Ihr eigenes WhatsApp-, Telegram- oder iMessage-Konto oder verbinden Sie als Admin den Slack-Workspace Ihres Teams mit Zu Slack hinzufügen.
7. Optional: Verbinden Sie einen Dienst. Verbinden Sie auf der Seite Integrationen ein Konto bei einem externen Dienst, damit Waka darin lesen und handeln kann.
8. Fragen Sie etwas. Schreiben Sie Ihre Anfrage in einfachen Worten, zum Beispiel „Fasse diese Seite für mich zusammen“ mit einem Link oder „Schick mir jeden Montag um 9 Uhr eine Liste der offenen Aufgaben“. Bevor Waka etwas tut, das Ihr Einverständnis braucht, bittet er Sie um Freigabe.
9. Wo Sie Ihr Ergebnis finden. Waka antwortet in dem Chat, in dem Sie gefragt haben. Dateien, die er sendet, kommen im Web-Chat als privater Download-Link an und in Chat-Apps als Anhänge. Geplante Ergebnisse erscheinen standardmäßig dort. In Slack können Sie einen Kanalbeitrag anfordern oder eine Direktnachricht an einen Kollegen freigeben. Sie können auch einen neuen Kanal für Ihren Teambericht bestätigen. Senden Sie `!stop`, um eine Antwort zu stoppen, oder `!mute`, um automatische Antworten in einem Kanal-Thread zu pausieren.

## Grenzen

- WhatsApp, Telegram, iMessage und Slack erscheinen erst, wenn sie für Ihre Installation eingerichtet sind.
- Sind E-Mail-Codes aktiviert und der Mailversand ist nicht verfügbar, versuchen Sie es erneut, sobald die Zustellung wieder läuft. Um einen Anmeldeanbieter zu verknüpfen oder eine E-Mail-Adresse hinzuzufügen, müssen Sie sich innerhalb der letzten 15 Minuten angemeldet haben. Wenn ein bestehendes Konto zum ersten Mal seine E-Mail-Adresse bestätigt, verknüpfen Sie die WhatsApp-, Telegram- und iMessage-Konten unter Chat-Apps erneut.
- Bei der Anmeldung mit Passwort gibt es kein Zurücksetzen des Passworts. Bewahren Sie Ihr Passwort daher sicher auf.
- Ein Einladungslink macht Sie immer zum Mitglied; nur eine Einladung kann Sie zum Admin machen. Eine Einladung funktioniert nur für die E-Mail-Adresse, an die sie gesendet wurde.
- Werden Sie auf einer Installation mit nur einem Team bei der Anmeldung nicht hinzugefügt, erscheint „Einladung anfordern“. Fragen Sie einen Admin oder nutzen Sie den Einladungslink des Teams.
- Ein Team kann bis zu 100 Mitglieder haben, ohne Personen, die Waka nur über Slack oder Microsoft Teams nutzen.
- Wo die Abrechnung aktiv ist (auf openwaka.com ist sie es), hat Ihr zuerst erstelltes Team Anspruch auf ein Start-Guthaben: standardmäßig 2,50 US-Dollar zum Start, einmalig weitere 10 US-Dollar für Slack oder Microsoft Teams (falls verfügbar), weitere 2,50 US-Dollar nach dem Verknüpfen einer Chat-App und weitere 10 US-Dollar, sobald jemand dem Team beitritt oder das Team einen Tarif bucht. Siehe [Guthaben und Abrechnung](credits-and-billing.md). Spätere Teams starten mit null.

## Häufige Irrtümer

- „Ich brauche eine Chat-App, um Waka zu nutzen.“ In der Regel nicht. Der Web-Chat funktioniert direkt nach der Anmeldung, außer Ihre Installation verlangt die ersten beiden Einrichtungsschritte.
- „Wenn ich dem Team eines Kollegen beitrete, muss ich mich zuerst registrieren.“ Nein. Öffnen Sie die Einladung oder den Einladungslink und melden Sie sich auf dieser Seite an oder erstellen Sie dort Ihr Konto.
- „Jede Chat-App hat einen eigenen Waka.“ Nein. Web-Chat, WhatsApp, Telegram, iMessage und Slack erreichen alle Waka desselben Teams. Jede App führt ihre eigene Unterhaltung, während Dateien und Gedächtnis übergreifend gelten.
