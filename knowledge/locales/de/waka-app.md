---
id: waka-app
title: Die Waka-App für Smartphone und Computer
summary: Nutzen Sie Waka in einer eigenen App: anmelden, Aufträge geben, sprechen statt tippen, Anfragen aus anderen Chat-Apps beantworten und einen privaten Chat von dort fortsetzen.
---

## Überblick

Die Waka-App zeigt denselben privaten Chat wie der [Web-Chat](web-chat.md) und daneben Ihre Aufträge. Ein Auftrag ist etwas, das Sie oder Ihr Team Waka gegeben haben. Er hat einen eigenen Chat mit den Ergebnissen und feste Zeiten, wenn er sich wiederholt.

In der App und im Web-Chat kann Waka auch einen privaten Chat fortsetzen, den Sie mit Waka in einer anderen Chat-App geführt haben.

## Verfügbarkeit und Voraussetzungen

- Ihr Team braucht Zugriff auf diese Vorschau.
- Die App ist für iPhone, Android-Smartphones, Mac und Windows. In den App-Stores gibt es sie noch nicht.
- Melden Sie sich mit dem Konto an, das Sie in der Web-Konsole nutzen.

## Verwendung

1. Öffnen Sie die App und wählen Sie, wie Sie sich anmelden. Ihr Browser öffnet sich. Bestätigen Sie dort, dass Sie die App selbst geöffnet haben, und Sie sind wieder in der App. Für einen anderen Weg wählen Sie dort **Zurück zur Waka-App**. Passiert nichts, geben Sie in der App die sechs Ziffern aus dem Browser ein.
2. Die Startseite zeigt **Waka fragen**, das ist Ihr eigener Chat, und darunter **Meine Aufträge** und **Aufträge vom Team**. Ein Schloss kennzeichnet Aufträge, die nur Sie sehen. Bei einem erledigten Auftrag sehen Sie, wie Wakas letzte Antwort beginnt. Solange ein Tool fehlt oder jemand noch nicht eingeladen ist, sagt eine Karte dort, was fehlt und welche kostenlosen Credits die erste Person bringt, die beitritt. Sie können die Karte schließen.
3. Sagen Sie im Feld unten auf der Startseite, was Sie brauchen, oder tippen Sie auf **+** für weitere Möglichkeiten. Öffnen Sie einen Auftrag, um Ergebnisse zu lesen, auch frühere, die Zeiten zu ändern, ihn zu pausieren oder zu löschen. Ergebnisse, die an Slack, Teams oder einen privaten Chat in einer anderen App gehen, lesen Sie dort. Kam das letzte Ergebnis nicht an, nennt die Seite des Auftrags den Grund, und ein gespeichertes Ergebnis lässt sich auf der Seite erneut senden.
4. Beantworten Sie Anfragen von Waka auf der Karte. Ihr eigener Chat zeigt auch Freigaben, die in Ihren privaten Chats mit Waka in Telegram, WhatsApp, iMessage, Slack und Teams warten. Einen Schritt, nach dem dort [eine Automatisierung fragt](automation-approvals.md), finden Sie auch auf der Seite des Auftrags. Nach Ihrer Antwort macht Waka in dieser App weiter.
5. Tippen Sie auf das Mikrofon und sprechen Sie bis zu zwei Minuten. Der Text landet im Nachrichtenfeld, damit Sie ihn vor dem Senden prüfen können. Mit der Büroklammer fügen Sie Fotos und Dateien hinzu.
6. Nach einer Antwort kann im leeren Nachrichtenfeld in Grau ein Vorschlag für Ihre nächste Nachricht in der Sprache des Gesprächs stehen. Am Computer übernehmen Sie ihn mit Tab, auf dem Smartphone oder Tablet mit dem Pfeil daneben. Vor dem Senden können Sie ihn ändern. Mit Esc, oder sobald Sie selbst etwas schreiben oder anhängen, verschwindet er. Nach einer erledigten Aufgabe in Ihrem eigenen Chat oder in einem Ihrer Aufträge kann Waka unter der Antwort außerdem bis zu 3 Schaltflächen für nächste Schritte anzeigen, um direkt weiterzumachen oder eine wiederkehrende Automatisierung zu speichern (Zeitplan und Ziel stehen auf der Schaltfläche; kostenpflichtige Daten bitten um Kostenbestätigung; Schaltflächen bleiben 7 Tage lang auch nach einem Neustart erhalten und verschwinden bei einer neuen Nachricht). Beides verbraucht eine kleine Menge [Credits](credits-and-billing.md). Admins können dies in der Web-Konsole im Tab Einstellungen unter Mitglieder ausschalten.
7. Um einen Chat aus einer anderen App fortzusetzen, sagen Sie hier oder im Web-Chat „Mach mit dem Angebot aus Telegram weiter“. Waka liest diesen Chat und antwortet dort, wo Sie gefragt haben.
8. Am Computer sagt Ihnen eine Mitteilung, was Waka herausgefunden hat oder wissen möchte, zum Beispiel „Die graue Decke ist in 3 Tagen ausverkauft. Soll ich Mia bitten, sie nachzubestellen?“ Wer Ihren Bildschirm sieht, kann das mitlesen. Sind Sie abgemeldet, kommen keine mehr, bis Sie sich wieder anmelden. Unter **Dieser Computer** in Ihrem Konto schalten Sie sie ein oder aus und legen fest, ob sich Waka beim Start des Computers öffnet.
9. Auf dem iPhone fragt die App einmal, ob Waka Ihnen Mitteilungen senden darf, sobald Sie Ihren ersten Auftrag haben. Danach kommt eine Mitteilung, wenn Sie etwas weder in der App noch im Web-Chat gelesen haben und wenn ein Ergebnis eine andere Chat-App nicht erreicht hat. Tippen Sie darauf, um den Auftrag zu öffnen. Ihre Antwort ändern Sie in den iPhone-Einstellungen unter **Mitteilungen**.
10. Um Ihr Konto zu löschen, tippen Sie auf der Startseite auf Ihr Bild und dann auf **Konto löschen**. Waka zeigt, welche Teams mit gelöscht werden, und schickt Ihnen zur Bestätigung einen Code per E-Mail. Was gelöscht wird und was bleibt, steht auf der Seite **Konto löschen** von openwaka.com. Datenschutzerklärung und Nutzungsbedingungen finden Sie unten im selben Bereich.

## Grenzen

- Waka kann nur Ihre eigenen, in den letzten 30 Tagen genutzten Einzelchats in verknüpften Apps fortsetzen, niemals Gruppen oder Kanäle. Schreiben Sie dort einmal, nachdem Ihr Team Zugriff auf die Vorschau hat, damit Waka den Chat findet. Andere Apps können weder den Web-Chat noch einander lesen. Dort erteilte Freigaben gelten hier nicht.
- Anfragen aus Gruppen und Kanälen erscheinen nicht in der App. Das gilt auch für die Frage einer Automatisierung, die in einer anderen Chat-App ihr Zeitlimit erreicht hat. Antworten Sie dort, wo sie angekommen sind. Liegt Ihre letzte WhatsApp-Nachricht an Waka mehr als 23 Stunden zurück, antworten Sie ebenfalls dort.
- Löschen Sie Ihren eigenen Auftrag, läuft er nicht mehr, und Ihr Chat dazu wird gelöscht. Beim Auftrag anderer können Sie nur Ihren eigenen Chat dazu löschen. Ein Admin ohne solchen Chat kann den Auftrag selbst löschen. Waka löscht auch die Erinnerungen, die Aufgaben für diesen Chat gespeichert haben. Wenn das nicht sofort gelingt, versucht Waka es im Hintergrund erneut.
- Eine Nachricht kann bis zu 10 Dateien mit jeweils höchstens 100 MB enthalten. Am Computer darf eine hineingezogene oder eingefügte Datei bis zu 64 MB groß sein.
- Smartphone verloren? Melden Sie die App in der Web-Konsole ab, im Profil unter [Angemeldete Geräte](signed-in-devices.md), oder im Chat. Auch ihre Mitteilungen enden dann. Wurde die App etwa eine Woche nicht verwendet, steht sie nicht mehr in der Liste, kann aber noch Mitteilungen erhalten. **Alle anderen abmelden** beendet auch diese. Die App zeigt die Zeit, zu der Sie sich in dem Browser angemeldet haben, über den Sie sie gestartet haben.
- Waka speichert Ihre Aufnahme nicht. Das Umwandeln in Text verbraucht eine kleine Menge [Credits](credits-and-billing.md).
- Android-Smartphones erhalten keine Mitteilungen. Ein iPhone erhält sie nur, wenn Ihr Waka dafür eingerichtet ist. Sonst fragt die App nicht danach. Ihr Text läuft über Apple und kann auf dem Sperrbildschirm stehen. Waka meldet sich weiterhin in Ihren Chat-Apps.
- Die Web-Konsole hat keine Liste aller Aufträge. Wiederkehrende stehen dort auf der Seite **Automatisierungen**. Den Chat zu einem Auftrag öffnen Sie dort über eine Ergebnis-E-Mail, eine Karte unter Aktivität oder die Details einer Ausführung.
- Abrechnung, Rollen, Team-Einstellungen, Tool-Berechtigungen, eigene APIs und das Veröffentlichen von Skills bleiben in der Web-Konsole.

## Häufige Irrtümer

- „Die App ist ein zweites Waka.“ Nein. Ihr Chat, die Chats zu Ihren Aufträgen und Ihr Team sind dieselben wie im Web.
- „Mein Team kann meinen Chat in der App lesen.“ Nein. Andere sehen nur Aufträge, die das ganze Team teilt.
