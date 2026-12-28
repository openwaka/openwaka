---
id: who-can-use-waka
title: Wer Waka nutzen kann
summary: Wer in welcher App mit Waka sprechen kann, wer Waka zu Slack hinzufügen kann, was die Anmeldung mit Slack bringt und wann Slack Connect externe Teilnehmer zulässt.
---

## Überblick

Waka prüft Absender und Team, bevor er eine Anfrage ausführt. Der Zugriff ist auf Mitglieder beschränkt, es sei denn, ein Admin aktiviert externe Anfragen für einen verifizierten Slack-Connect-Kanal.

Mitglieder haben getrennte Unterhaltungen. In Direktchats können sie persönliche Konten nutzen. Welche Chats auf gespeicherte Dateien zugreifen können, erfahren Sie unter [Dateien, Code und Medien](files-and-code.md).

## Verfügbarkeit und Voraussetzungen

Wer mit Waka sprechen kann, nach Chat-App:

- Web-Chat: alle, die in der Konsole angemeldet und Mitglied des Teams sind. Jede Person hat pro Team ihre eigene Unterhaltung.
- WhatsApp: Teammitglieder, die ihr WhatsApp-Konto auf der Seite Chat-Apps verknüpft haben. Eine Nummer, die nicht verknüpft ist, erhält eine Antwort mit einem Link zur Einrichtung, und es läuft keine Anfrage.
- Telegram: Teammitglieder, die ihr Telegram-Konto unter Chat-Apps verknüpft haben. Ein nicht verknüpftes Konto erhält den Hinweis, es zuerst unter Chat-Apps zu verknüpfen.
- iMessage: Teammitglieder, die ihre Telefonnummer unter Chat-Apps verknüpft und das Team mit JA bestätigt haben. Eine nicht verknüpfte Nummer erhält höchstens einmal pro Stunde eine Antwort mit einem Link zur Einrichtung, und es läuft keine Anfrage. Wo der Admin die iMessage-Nummer weitergibt, erhält eine Nummer, die er nicht hinzugefügt hat, gar keine Antwort.
- E-Mail: Teammitglieder, die von ihrer bestätigten Anmeldeadresse schreiben, falls [E-Mail](channel-email.md) für das Team eingeschaltet ist. Unbekannte Absender erhalten höchstens einmal am Tag einen Anmeldelink.
- Slack: Personen im Slack-Workspace, den Ihr Team-Admin verbunden hat. Stimmt die verifizierte Slack-E-Mail-Adresse einer Person mit einem Konto im Team überein, nutzt sie dieses Konto. Jedes andere vollwertige Mitglied des Workspaces wird mit der ersten DM, Formularantwort, @-Erwähnung oder einem [passenden Kanalbeitrag](channel-slack.md) Nur-Slack-Mitglied des Teams.

WhatsApp, Telegram, iMessage und E-Mail müssen für Ihre Installation eingerichtet und Slack muss von einem Team-Admin verbunden sein, bevor sie jemand nutzen kann.

Im [Microsoft-Teams-Pilotprojekt](channel-teams.md) können berechtigte Beschäftigte private Chats und verifizierte interne Unterhaltungen nutzen. Stimmen Teams-E-Mail und Microsoft-Anmeldename mit der bestätigten E-Mail genau eines Waka-Teammitglieds überein oder haben Sie dieses Microsoft-Konto im Profil verbunden, gilt diese Mitgliedschaft auch für mehrere entsprechend zugeordnete Teams-Identitäten. Ein gleicher Anzeigename verknüpft keine Konten. Bei aktiviertem automatischem Beitritt können berechtigte Beschäftigte per Direktnachricht oder interner Erwähnung beitreten. Sonst haben nur bestehende Mitglieder Zugriff, auch reine Teams-Mitglieder. Entfernte Mitglieder können so nicht erneut beitreten. Unter **Chat-Apps → Microsoft Teams → Verwalten** können Admins die Nutzung in Teams per E-Mail-Adresse auf ausgewählte Personen beschränken oder einzelne Personen sperren. Admins können Waka immer nutzen. Wer keinen Zugriff hat, erfährt, an wen er sich wenden kann. Nach einer internen Antwort oder einem geplanten Ergebnis können nur bestehende Mitglieder ohne Erwähnung nachfragen. Mit der separat aktivierten Vorschau dürfen bestehende interne Mitglieder Waka in einer verifizierten externen Unterhaltung ausdrücklich erwähnen und eine Frage stellen. Gäste und Personen aus anderen Organisationen können keine Anfragen stellen. Andere Nachrichten ohne Erwähnung führen weder zu einer Mitgliedschaft noch zu einem öffentlichen Zugriffshinweis.

## Verwendung

- Um einem Kollegen Zugriff zu geben, lädt ein Team-Admin ihn per E-Mail ein oder teilt den Einladungslink des Teams auf der Seite Mitglieder. In einem verbundenen Slack-Workspace können vollwertige Mitglieder des Workspaces Waka einfach per Direktnachricht oder @-Erwähnung ansprechen. Um auch Team-Docs und die Web-Konsole zu öffnen, wählen sie auf der Anmeldeseite „Mit Slack fortfahren“ und treten dem Team damit als Mitglied bei.
- Um Waka in einen neuen Slack-Workspace zu bringen, klicken Sie auf der Slack-Seite von Waka auf „Zu Slack hinzufügen“. Ein Waka-Konto brauchen Sie vorher nicht. Sie werden Admin des neu eingerichteten Teams. Verlangt die Installation [Early Access](early-access.md), brauchen Sie vorher eine Zusage.
- Antwortet Waka, dass Sie Ihr Konto verknüpfen müssen, öffnen Sie Chat-Apps in der Web-Konsole und verknüpfen Sie dort WhatsApp, Telegram oder iMessage.
- Nutzen Sie nur Slack und möchten Ihr persönliches Gedächtnis und Ihre privaten Konten haben, wählen Sie auf der Anmeldeseite „Mit Slack fortfahren“, sofern verfügbar. Oder melden Sie sich mit derselben verifizierten E-Mail-Adresse wie in Ihrem Slack-Profil an und treten Sie dem Team per Einladung oder Einladungslink bei. Waka erkennt Sie dann in Slack als dieses Konto.

## Grenzen

- „Mit Microsoft Teams fortfahren“ öffnet, sofern verfügbar, die Konsole und Dateien aus Teams-Unterhaltungen mit Ihrem Arbeitskonto. Ihre Teams-Chats und Automatisierungen bleiben Ihnen erhalten. Haben Sie das Konto stattdessen im Profil verbunden, melden Sie sich einmal so an, um frühere Teams-Chats zu übernehmen. Bei aktiviertem automatischem Beitritt kommen Mitarbeitende auch ins Team, sofern die Zugriffslisten für Teams sie nicht ausschließen. Gäste und entfernte Mitglieder nicht.
- Slack-Gäste (mit einem oder mehreren Kanälen) können Waka nicht nutzen, es sei denn, ihre verifizierte Slack-E-Mail-Adresse stimmt mit einem Konto im Team überein. Dann nutzen sie dieses Konto. Andere Gäste erfahren von Waka, dass sie ein verifiziertes Waka-Teamkonto mit derselben E-Mail-Adresse benötigen. Die Anmeldung mit Slack nimmt Gäste nicht ins Team auf. Ein Admin muss sie einladen.
- Die Anmeldung mit Slack nimmt Sie nur dann in ein Team auf, wenn Slack Ihre E-Mail-Adresse bestätigt hat und Ihr Waka-Konto dieselbe Adresse nutzt. Wer das Team verlassen hat oder entfernt wurde, kommt so nicht zurück, und ein Team mit bereits 100 Mitgliedern nimmt niemanden mehr auf. Wenden Sie sich in diesen Fällen an einen Admin.
- Ohne Waka-Konto können nur vollwertige Mitglieder des Workspaces, keine Gäste, mit einer in Slack bestätigten E-Mail-Adresse Waka hinzufügen. Das neue Konto übernimmt Namen, E-Mail-Adresse und Zeitzone aus Slack. Gehört zu dieser Adresse bereits ein nie verifiziertes Waka-Konto, melden Sie sich zuerst dort an.
- Ein Slack-Workspace gehört zu genau einem Waka-Team. Nur dessen Admins können Waka erneut hinzufügen. Andere vollwertige Mitglieder des Workspaces treten dem Team bei, indem sie sich mit Slack anmelden.
- Externe Teilnehmer müssen Waka in einem aktivierten Kanal mit @ erwähnen. Das gibt ihnen keine Team-Mitgliedschaft. Bots und gelöschte Konten können keine Anfragen stellen.
- Waka erklärt Zugriffsbeschränkungen standardmäßig privat. Teams mit aktivierten öffentlichen Hinweisen sehen die erste Ablehnung im Thread. In den nächsten 10 Minuten sieht nur der Absender jeden weiteren [Hinweis](slack-notices.md) in diesem Thread.
- Geteilte Kanäle nutzen standardmäßig nur das Kanal-Gedächtnis. [Slack-Connect-Berechtigungen](channel-slack.md) können auch das Lesen und Aktualisieren des Team-Gedächtnisses erlauben.
- Das persönliche Gedächtnis wird nur in Eins-zu-eins-Chats genutzt: Web-Chat, E-Mail, verknüpftes WhatsApp, Telegram oder iMessage und Direktnachrichten in Slack oder im Teams-Pilotprojekt (für Personen mit vollwertigem Konto). In Kanälen nutzt Waka das Team- und Kanal-Gedächtnis, soweit der Kanal es zulässt.
- KI-Antworten in WhatsApp sind nach Region begrenzt. Standardmäßig erhalten nur Nummern aus der EU, Island, Liechtenstein, Norwegen, Brasilien und der Türkei Antworten. Andere Nummern können sich verknüpfen, erhalten aber den Hinweis „Für diese Nummer nicht verfügbar“. Der Admin der Installation kann die Prüfung abschalten oder ein Team ausnehmen, damit seine verknüpften Mitglieder aus jeder Region chatten können.
- WhatsApp, Telegram und iMessage sind nur private Chats. In Gruppen arbeitet Waka dort nicht.
- Ein WhatsApp-Konto, ein Telegram-Konto oder eine iMessage-Nummer gehört immer nur einem Teammitglied. Ein Wechsel zu einem anderen Mitglied erfordert eine Bestätigung im verknüpften Chat.

## Häufige Irrtümer

- „Jede Person, die die WhatsApp-Nummer, den Telegram-Bot oder die iMessage-Nummer findet, kann unseren Waka nutzen.“ Nein. Nicht verknüpfte Konten erhalten eine Einrichtungsanleitung, keine Antworten.
- Der Beitritt zu einem Slack-Kanal gibt Gästen keinen Zugriff auf Waka.
- „Nur-Slack-Mitglieder sind dasselbe wie vollwertige Mitglieder.“ Sie können in Slack chatten und das Team- und Kanal-Gedächtnis nutzen, aber sie haben keinen Konsolenzugang und kein persönliches Gedächtnis und können keine Admins sein, bis sie „Mit Slack fortfahren“ wählen oder dem Team mit einem passenden verifizierten Konto beitreten.
- „Für ein in Slack geteiltes Team-Doc brauche ich eine Einladung.“ Nicht als vollwertiges Mitglied des verbundenen Workspaces: Wählen Sie „Mit Slack fortfahren“. Ist Ihr Workspace mit keinem Team verbunden, erhalten Sie mit der Slack-Anmeldung nur ein Waka-Konto.
- Wenn Sie externe Anfragen aktivieren, nutzt Waka gemeinsames Team-Wissen in Antworten, die externe Teilnehmer sehen. Prüfen Sie vorher den Teilnehmerkreis des Kanals.
