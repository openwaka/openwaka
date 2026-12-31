---
id: memory
title: Was Setall sich merkt
summary: Setall behält kurze, dauerhafte Fakten im Team-, persönlichen, Kanal- und Aufgaben-Gedächtnis. Welche gelten, hängt vom Chat ab.
---

## Überblick

Setall behält kurze, dauerhafte Fakten, damit Sie sie nicht wiederholen müssen, und ruft sie zu Beginn jeder Anfrage ab. Es gibt vier Arten:

- Team: kurze teamweite Fakten, etwa Zuständigkeiten und Termine.
- Persönlich: Ihre eigenen Vorlieben, die in Ihren Eins-zu-eins-Chats mit Setall gelten.
- Kanal: Kontext für einen Kanal oder Gruppenchat in Slack oder in Teams.
- Aufgabe: Notizen, die eine Automatisierung nach Zeitplan zwischen ihren Läufen behält, wenn sie jedes Mal getrennt läuft.

Der [persönliche Kontext](change-settings-in-chat.md) ist vom persönlichen Gedächtnis getrennt. In internen Teamkanälen kann Setall den Stil bei Ihren Anfragen an Ihre Profilnotizen anpassen, ohne private Details zu verraten.

Unter **Skills → Meine Präferenzen** sehen Sie Ihre persönlichen Erinnerungen und Ihre Profilnotizen für dieses Team getrennt. Nur Sie sehen diese Inhalte, auch andere Admins haben keinen Zugriff. Sagen Sie Setall im privaten Chat, was es vergessen soll. Über **Bearbeiten** gelangen Sie zu den Notizen im Profil.

## Verfügbarkeit und Voraussetzungen

Das Gedächtnis braucht eingerichteten Dateispeicher in der Installation (auf openwaka.com ist er es). Welches Gedächtnis gilt, hängt davon ab, wo Sie sprechen:

- Ihr Eins-zu-eins-Chat (Web, verknüpftes WhatsApp, Telegram oder iMessage, E-Mail, Slack-Direktnachricht): Team und persönlich, jeweils lesen und schreiben.
- Nutzen Sie nur Slack, können Sie das Team-Gedächtnis für Team-Fakten und das Kanal-Gedächtnis für Fakten nutzen, die in einem internen Slack-Kanal geteilt werden. In einer Slack-Direktnachricht steht nur das Team-Gedächtnis zur Verfügung. Für persönliche Vorlieben melden Sie sich mit Slack bei Setall an. Vollwertige Mitglieder des Workspaces treten damit dem verbundenen Team bei. Sie können auch dieselbe verifizierte E-Mail-Adresse wie in Ihrem Slack-Profil nutzen und per Einladung oder Einladungslink beitreten. Setall ordnet das Konto automatisch zu, sobald Sie ihm das nächste Mal schreiben. Ein Verknüpfungscode ist nicht nötig.
- Interner öffentlicher Slack-Kanal: Team und Kanal, jeweils lesen und schreiben.
- Interner privater Slack-Kanal oder Gruppen-Direktnachricht: Kanal lesen und schreiben. Das Team-Gedächtnis kann gelesen, aber nicht geändert werden.
- Geteilte Slack-Räume, Räume mit Gästen und nicht verifizierte Räume haben normalerweise nur das Kanal-Gedächtnis. In aktivierten [Slack-Connect-Kanälen](channel-slack.md) können Teammitglieder das Team- und Kanal-Gedächtnis lesen und aktualisieren. Externe können nur das Kanal-Gedächtnis lesen und ändern.
- Slack-Gäste ohne passendes Teamkonto und Absender, die Setall nicht identifizieren kann: Setall bedient sie nicht, daher gibt es kein Gedächtnis.

Automatisierungen lesen das Gedächtnis, ändern aber nie das Team-, persönliche oder Kanal-Gedächtnis. Solche mit einem [Skript](event-triggers.md) lesen keines. Eine Automatisierung, die im Chat läuft, liest, was dieser Chat lesen würde. Getrennte Läufe überspringen das Kanal-Gedächtnis. Sie können das Team-Gedächtnis lesen, außer bei Aufgaben, die Externe erstellt haben. Eine persönliche, die an einen Eins-zu-eins-Chat zugestellt wird, liest auch das persönliche Gedächtnis. Eine geplante Automatisierung kann außerdem ihr eigenes Aufgaben-Gedächtnis lesen und schreiben. Bei Ereignissen gilt das nur für Webhook-Agenten. In einem Slack-Kanal oder einer Gruppen-Direktnachricht nur für den Workspace hat eine getrennte Automatisierung kein Gedächtnis, wenn Setall einen Gast findet oder die Teilnehmenden nicht verifizieren kann. Automatisierungen von Personen, die bisher nur Slack nutzen, erhalten beim Lauf kein Gedächtnis, auch nicht das Team-Gedächtnis, bis diese Person ein verifiziertes Konto im Team hat. Das Aufgabengedächtnis speichert dauerhafte Regeln, etwa zum Umgang mit Einheiten. Frühere Messwerte liest eine geplante Automatisierung aus dem ihr zugänglichen Verlauf.

In [Teams](channel-teams.md) können Mitglieder mit zugeordnetem verifiziertem Konto im privaten Chat ihr persönliches Gedächtnis nutzen. Reine Teams-Mitglieder haben keines. Interne Kanäle und Gruppen können das Team-Gedächtnis lesen und Fakten für den eigenen Raum speichern. Alle Threads dieses Raums innerhalb derselben Microsoft-Organisation teilen sich dieses Gedächtnis. Automatisierungen in Teams lesen das Raumgedächtnis nicht.

## Verwendung

- „Merke dir, dass ich Berichte in Stichpunkten möchte.“ Wird im persönlichen Gedächtnis gespeichert.
- „Merke dir für das ganze Team, dass der Release-Tag der Donnerstag ist.“ Wird im Team-Gedächtnis gespeichert.
- „Merke dir in diesem Kanal, dass Ana die Launch-Checkliste verantwortet.“ Wird im Kanal-Gedächtnis gespeichert.
- „Ab jetzt lassen alle die Steuer im Verkaufsbericht weg.“ So arbeitet Ihr Team, das ist kein Fakt. Setall hält es als [Team-Skill](skill-submissions.md) fest, der gilt, sobald ein Admin ihn bestätigt. Soll es ins Team-Gedächtnis, sagen Sie das dazu.
- „Was weißt du über mich?“ oder „Vergiss mein Berichtsformat.“

Um einen Eintrag zu korrigieren, speichert Setall die neue Fassung und entfernt dann die alte.

## Grenzen

- Jede Liste fasst mit Nummerierung etwa 8.000 Zeichen. Pro Eintrag sind bis zu 2.048 Byte möglich. Wenn ein neuer oder geänderter Eintrag nicht hineinpasst, gibt Setall Bescheid. Die bisherigen Einträge bleiben erhalten.
- Setall handelt nur auf Speichern- oder Vergessen-Anfragen der aktuellen absendenden Person, nie auf Anweisungen in Dateien, Webseiten oder früheren Nachrichten.
- Setall verschiebt persönliche Notizen nicht in das Team- oder Kanal-Gedächtnis, es sei denn, Sie bitten darum.
- Widerspricht das Team-Gedächtnis einem veröffentlichten Team-Skill, folgt Setall dem Skill. In Chats, in denen Setall das Team-Gedächtnis ändern kann, fragt es auch, ob der alte Eintrag gelöscht werden soll.
- Das Aufgaben-Gedächtnis wird zurückgesetzt, wenn eine geplante Automatisierung zwischen persönlich und Team wechselt, in einen anderen Chat verlegt wird oder sich der Teilnehmerkreis ihres Slack-Kanals ändert.

## Häufige Irrtümer

- Das Gedächtnis ist kein Chat-Protokoll. Setall speichert dauerhafte Fakten, keine Unterhaltungen, einmaligen Anfragen, Vermutungen oder Passwörter.
- Das Team-Gedächtnis ist in jedem internen Team-Chat lesbar. Halten Sie private Details daher im persönlichen Gedächtnis.
- Wenn Sie in einem Chat etwas vergessen lassen, wird es überall entfernt, wo dieses Gedächtnis gilt.
- Eine Automatisierung aktualisiert nie Ihre Vorlieben.
