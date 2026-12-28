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

- Web: angemeldete Teammitglieder, je eine private Unterhaltung pro Team.
- WhatsApp/Telegram: unter Chat-Apps verknüpfte Mitglieder. Andere erhalten Einrichtungshinweise, keine ausgeführte Anfrage.
- iMessage: verknüpfte Nummer, Team mit JA bestätigt. Andere erhalten höchstens stündlich einen Einrichtungslink. Bei vom Admin verteilten Nummern bekommen nicht hinzugefügte Personen keine Antwort.
- Slack: im verbundenen Workspace ordnet die bestätigte E-Mail ein Teamkonto zu. Sonstige Vollmitglieder erhalten bei DM, Formularantwort, Erwähnung oder [geeignetem Beitrag](channel-slack.md) reinen Slack-Zugang.

WhatsApp, Telegram und iMessage müssen für Ihre Installation eingerichtet und Slack muss von einem Team-Admin verbunden sein, bevor sie jemand nutzen kann.

Im [Teams-Pilot](channel-teams.md) nutzen berechtigte Beschäftigte private und geprüfte interne Chats. Teams-E-Mail und Microsoft-Anmeldename müssen genau einem bestätigten Teamkonto entsprechen, oder die Microsoft-Verbindung im Profil gilt. Mehrere passende Identitäten sind erlaubt; gleiche Anzeigenamen reichen nicht. Automatischer Beitritt erlaubt DM/interne Erwähnung, sonst nur bestehende Mitglieder. Entfernte Personen kehren so nicht zurück. Admins beschränken unter **Chat-Apps → Microsoft Teams → Verwalten** E-Mail-Zugriffslisten; Admins selbst behalten Zugriff. Abgewiesene erfahren ihren Ansprechpartner. Nur Mitglieder fragen nach internen Antworten oder geplanten Ergebnissen ohne Erwähnung nach. Die optionale externe Vorschau erlaubt bestehenden internen Mitgliedern ausdrücklich erwähnte Anfragen in geprüften externen Chats, nie Gästen oder fremden Organisationen. Andere Nachrichten ohne Erwähnung erzeugen weder Beitritt noch öffentlichen Hinweis.

## Verwendung

- Admins laden unter Mitglieder per E-Mail oder Teamlink ein. Slack-Vollmitglieder starten per DM/@Waka; **Mit Slack fortfahren** gibt ihnen auch Konsole und Team-Docs.
- Zu Slack hinzufügen erstellt ein Team ohne Vorabkonto, sofern die nötige [Early-Access-Zusage](early-access.md) vorliegt. Sie werden Admin.
- Antwortet Waka, dass Sie Ihr Konto verknüpfen müssen, öffnen Sie Chat-Apps in der Web-Konsole und verknüpfen Sie dort WhatsApp, Telegram oder iMessage.
- Für persönliche Erinnerungen und Konten **Mit Slack fortfahren** wählen oder mit passender bestätigter Slack-E-Mail anmelden und per Einladung beitreten. Waka erkennt dann dieses Konto.

## Grenzen

- **Mit Microsoft Teams fortfahren** öffnet Konsole und Dateien mit dem Arbeitskonto und übernimmt Chats/Automatisierungen. Nach Profilverknüpfung einmal so anmelden. Automatischer Beitritt beachtet Zugriffslisten und schließt Gäste/Entfernte aus.
- Slack-Gäste brauchen eine Admineinladung und ein Teamkonto mit derselben bestätigten E-Mail. Slack-Anmeldung allein nimmt Gäste nicht auf; Waka erklärt diese Grenze.
- Slack-Anmeldung braucht dieselbe bestätigte E-Mail. Ausgetretene/Entfernte und volle Teams (100 Mitglieder) brauchen Hilfe eines Admins.
- Installation ohne Waka-Konto verlangt Slack-Vollmitgliedschaft und bestätigte E-Mail. Name, E-Mail und Zeitzone kommen aus Slack. Besteht ein unbestätigtes Konto mit dieser Adresse, zuerst dort anmelden.
- Ein Slack-Workspace gehört zu genau einem Waka-Team. Nur dessen Admins können Waka erneut hinzufügen. Andere vollwertige Mitglieder des Workspaces treten dem Team bei, indem sie sich mit Slack anmelden.
- Externe Teilnehmer müssen Waka in einem aktivierten Kanal mit @ erwähnen. Das gibt ihnen keine Team-Mitgliedschaft. Bots und gelöschte Konten können keine Anfragen stellen.
- Waka erklärt Zugriffsbeschränkungen standardmäßig privat. Teams mit aktivierten öffentlichen Hinweisen sehen die erste Ablehnung im Thread. In den nächsten 10 Minuten sieht nur der Absender jeden weiteren [Hinweis](slack-notices.md) in diesem Thread.
- Geteilte Kanäle nutzen standardmäßig nur das Kanal-Gedächtnis. [Slack-Connect-Berechtigungen](channel-slack.md) können auch das Lesen und Aktualisieren des Team-Gedächtnisses erlauben.
- Das persönliche Gedächtnis wird nur in Eins-zu-eins-Chats genutzt: Web-Chat, verknüpftes WhatsApp, Telegram oder iMessage und Direktnachrichten in Slack oder im Teams-Pilotprojekt (für Personen mit vollwertigem Konto). In Kanälen nutzt Waka das Team- und Kanal-Gedächtnis, soweit der Kanal es zulässt.
- WhatsApp antwortet standardmäßig nur Nummern aus EU, Island, Liechtenstein, Norwegen, Brasilien und Türkei. Andere können sich verknüpfen, sehen aber „Für diese Nummer nicht verfügbar“. Betreiber können die Prüfung abschalten oder Teams ausnehmen.
- WhatsApp, Telegram und iMessage sind nur private Chats. In Gruppen arbeitet Waka dort nicht.
- Ein WhatsApp-Konto, ein Telegram-Konto oder eine iMessage-Nummer gehört immer nur einem Teammitglied. Ein Wechsel zu einem anderen Mitglied erfordert eine Bestätigung im verknüpften Chat.

## Häufige Irrtümer

- Eine gefundene Chatnummer oder ein Bot-Link gewährt keinen Zugriff.
- Der Beitritt zu einem Slack-Kanal gibt Gästen keinen Zugriff auf Waka.
- Nur-Slack-Mitglieder haben Team-/Kanalgedächtnis, keine Konsole, Adminrolle oder persönliche Erinnerung. Regulärer Beitritt mit passender bestätigter E-Mail oder Slack-Anmeldung ändert das.
- Vollmitglieder öffnen Team-Docs per Slack-Anmeldung ohne Einladung. Ohne verbundenes Team erzeugt diese nur ein Konto.
- Wenn Sie externe Anfragen aktivieren, nutzt Waka gemeinsames Team-Wissen in Antworten, die externe Teilnehmer sehen. Prüfen Sie vorher den Teilnehmerkreis des Kanals.
