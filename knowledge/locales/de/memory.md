---
id: memory
title: Was Waka sich merkt
summary: Waka behält kurze, dauerhafte Fakten im Team-, persönlichen, Kanal- und Aufgaben-Gedächtnis. Welche gelten, hängt vom Chat ab.
---

## Überblick

Waka behält kurze, dauerhafte Fakten, damit Sie sie nicht wiederholen müssen, und ruft sie zu Beginn jeder Anfrage ab. Es gibt vier Arten:

- Team: kurze teamweite Fakten, etwa Zuständigkeiten und Termine. Eine kurze angeheftete Liste ist bei jeder Anfrage dabei. Referenznotizen, etwa Fakten zu einem Kunden, einem Lieferanten oder einem Produkt, stehen in benannten Themen, die Waka liest, wenn eine Anfrage sie braucht.
- Persönlich: Ihre eigenen Vorlieben, die in Ihren Eins-zu-eins-Chats mit Waka gelten.
- Kanal: Kontext für einen Kanal oder Gruppenchat in Slack oder im Teams-Pilotprojekt.
- Aufgabe: Notizen, die eine Automatisierung nach Zeitplan zwischen ihren Läufen behält, wenn sie jedes Mal getrennt läuft.

Der [persönliche Kontext](change-settings-in-chat.md) ist vom persönlichen Gedächtnis getrennt. In internen Teamkanälen kann Waka den Stil bei Ihren Anfragen an Ihre Profilnotizen anpassen, ohne private Details zu verraten.

## Verfügbarkeit und Voraussetzungen

Das Gedächtnis braucht eingerichteten Dateispeicher in der Installation (auf openwaka.com ist er es). Welches Gedächtnis gilt, hängt davon ab, wo Sie sprechen:

- Ihr Eins-zu-eins-Chat (Web, verknüpftes WhatsApp, Telegram oder iMessage, Slack-Direktnachricht): Team und persönlich, jeweils lesen und schreiben.
- Nutzen Sie nur Slack, können Sie das Team-Gedächtnis für Team-Fakten und das Kanal-Gedächtnis für Fakten nutzen, die in einem internen Slack-Kanal geteilt werden. In einer Slack-Direktnachricht steht nur das Team-Gedächtnis zur Verfügung. Für persönliche Vorlieben melden Sie sich mit Slack bei Waka an. Vollwertige Mitglieder des Workspaces treten damit dem verbundenen Team bei. Sie können auch dieselbe verifizierte E-Mail-Adresse wie in Ihrem Slack-Profil nutzen und per Einladung oder Einladungslink beitreten. Waka ordnet das Konto automatisch zu, sobald Sie ihm das nächste Mal schreiben. Ein Verknüpfungscode ist nicht nötig.
- Interner öffentlicher Slack-Kanal: Team und Kanal, jeweils lesen und schreiben.
- Interner privater Slack-Kanal oder Gruppen-Direktnachricht: Kanal lesen und schreiben. Das Team-Gedächtnis kann gelesen, aber nicht geändert werden.
- Geteilte Slack-Räume, Räume mit Gästen und nicht verifizierte Räume haben normalerweise nur das Kanal-Gedächtnis. In aktivierten [Slack-Connect-Kanälen](channel-slack.md) können Mitglieder und berechtigte externe Teilnehmer sowohl das Team- als auch das Kanal-Gedächtnis lesen und aktualisieren, nicht aber die Themen des Teams.
- Slack-Gäste ohne passendes Teamkonto und Absender, die Waka nicht identifizieren kann: Waka bedient sie nicht, daher gibt es kein Gedächtnis.

Automatisierungen lesen das Gedächtnis, ändern aber nie das Team-, persönliche oder Kanal-Gedächtnis. Solche mit einem [Skript](event-triggers.md) lesen keines. Eine Automatisierung, die im Chat läuft, liest, was dieser Chat lesen würde. Eine Automatisierung, die getrennt läuft, liest das Team-Gedächtnis, nicht das Kanal-Gedächtnis. Eine persönliche, die an einen Eins-zu-eins-Chat zugestellt wird, liest auch das persönliche Gedächtnis. Eine geplante Automatisierung kann außerdem ihr eigenes Aufgaben-Gedächtnis lesen und schreiben. Durch ein Ereignis gestartete haben keines. In einem Slack-Kanal oder einer Gruppen-Direktnachricht nur für den Workspace hat eine getrennte Automatisierung kein Gedächtnis, wenn Waka einen Gast findet oder die Teilnehmenden nicht verifizieren kann. Automatisierungen von Personen, die bisher nur Slack nutzen, erhalten beim Lauf kein Gedächtnis, auch nicht das Team-Gedächtnis, bis diese Person ein verifiziertes Konto im Team hat. Das Aufgabengedächtnis speichert dauerhafte Regeln, etwa zum Umgang mit Einheiten. Frühere Messwerte liest eine geplante Automatisierung aus dem ihr zugänglichen Verlauf.

Im [Teams-Pilotprojekt](channel-teams.md) können Mitglieder mit zugeordnetem verifiziertem Konto im privaten Chat ihr persönliches Gedächtnis nutzen. Reine Teams-Mitglieder haben keines. Interne Kanäle und Gruppen können das Team-Gedächtnis lesen und Fakten für den eigenen Raum speichern. Alle Threads dieses Raums innerhalb derselben Microsoft-Organisation teilen sich dieses Gedächtnis. Automatisierungen in Teams lesen das Raumgedächtnis nicht.

## Verwendung

- „Merke dir, dass ich Berichte in Stichpunkten möchte.“ Wird im persönlichen Gedächtnis gespeichert.
- „Merke dir für das ganze Team, dass der Release-Tag der Donnerstag ist.“ Wird im Team-Gedächtnis gespeichert.
- „Speichere für das Team unter Acme, dass deren Vertrag im März verlängert wird.“ Wird im Thema Acme des Teams gespeichert.
- „Wann verlängert Acme?“ Waka sieht vor der Antwort im passenden Thema des Teams nach.
- „Merke dir in diesem Kanal, dass Ana die Launch-Checkliste verantwortet.“ Wird im Kanal-Gedächtnis gespeichert.
- „Ab jetzt lassen alle die Steuer im Verkaufsbericht weg.“ So arbeitet Ihr Team, das ist kein Fakt. Waka hält es als [Team-Skill](skill-submissions.md) fest, der gilt, sobald ein Admin ihn bestätigt. Soll es ins Team-Gedächtnis, sagen Sie das dazu.
- „Was weißt du über mich?“ oder „Vergiss mein Berichtsformat.“

Um einen Eintrag zu korrigieren, speichert Waka die neue Fassung und entfernt dann die alte.

## Grenzen

- Jeder Eintrag kann bis zu 2.048 Byte groß sein. Das persönliche, das Kanal- und das Aufgaben-Gedächtnis sowie die angeheftete Liste des Teams fassen jeweils insgesamt etwa 4.000 Zeichen. Ist eines davon voll, muss ein veralteter Eintrag entfernt werden, bevor ein weiterer gespeichert wird. Team-Fakten können stattdessen in ein Thema.
- Das Team-Gedächtnis kann bis zu 50 Themen mit jeweils etwa 8.000 Zeichen haben. Waka findet Team-Notizen anhand der Wörter in der Anfrage, nicht anhand der Bedeutung. Nennen Sie daher am besten den Kunden, den Lieferanten oder das Produkt.
- Waka handelt nur auf Speichern- oder Vergessen-Anfragen der aktuellen absendenden Person, nie auf Anweisungen in Dateien, Webseiten oder früheren Nachrichten.
- Waka verschiebt persönliche Notizen nicht in das Team- oder Kanal-Gedächtnis, es sei denn, Sie bitten darum.
- Widerspricht das Team-Gedächtnis samt seinen Themen einem veröffentlichten Team-Skill, folgt Waka dem Skill. In Chats, in denen Waka das Team-Gedächtnis ändern kann, fragt es auch, ob der alte Eintrag gelöscht werden soll.
- Das Aufgaben-Gedächtnis wird zurückgesetzt, wenn eine geplante Automatisierung zwischen persönlich und Team wechselt, in einen anderen Chat verlegt wird oder sich der Teilnehmerkreis ihres Slack-Kanals ändert.

## Häufige Irrtümer

- Das Gedächtnis ist kein Chat-Protokoll. Waka speichert dauerhafte Fakten, keine Unterhaltungen, einmaligen Anfragen, Vermutungen oder Passwörter.
- Das Team-Gedächtnis ist samt seinen Themen in jedem internen Team-Chat lesbar. Halten Sie private Details daher im persönlichen Gedächtnis.
- Waka lädt nicht alle Team-Notizen in jede Anfrage. Es sieht die Namen der Themen und liest ein Thema, wenn die Anfrage es braucht.
- Wenn Sie in einem Chat etwas vergessen lassen, wird es überall entfernt, wo dieses Gedächtnis gilt.
- Eine Automatisierung aktualisiert nie Ihre Vorlieben.
