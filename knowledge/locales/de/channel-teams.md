---
id: channel-teams
title: Waka in Microsoft Teams
summary: Wer am Teams-Pilotprojekt teilnehmen kann, wie Sie Waka privat oder in internen Gruppen ansprechen und wo Sie Antworten und Freigabekarten erhalten.
source: d250920adba8
---

## Überblick

Beschäftigte eines Pilotteams können Waka eine private Textnachricht senden oder ihn in einem internen Kanal oder Gruppenchat mit @Waka erwähnen. Waka antwortet in derselben Unterhaltung. In einem Kanal bleibt die Antwort im Thread der Frage.

## Verfügbarkeit und Voraussetzungen

Ihr Waka-Team muss ausdrücklich für das Pilotprojekt freigeschaltet sein. Ein Waka-Admin mit der Rolle „Globaler Administrator“ bei Microsoft verknüpft die Microsoft-Organisation unter **Chat-Apps**. Ein Teams-Admin installiert die Waka-App mit dem heruntergeladenen Paket. Der Betreiber muss den Bot so konfigurieren, dass Teams Nachrichten an Waka zustellt.

Waka gleicht Ihre Identität im Microsoft-Verzeichnis mit den verifizierten Konten im verknüpften Team ab. Berechtigte Beschäftigte ohne passendes Konto erhalten bei der ersten Nutzung eine reine Teams-Mitgliedschaft. Gäste und externe Personen können nicht teilnehmen. Kann Waka die Teilnehmenden einer Unterhaltung nicht verifizieren, werden dort keine Anfragen beantwortet.

## Verwendung

- Stellen Sie Ihre Frage im privaten Chat. Wählen Sie in einem internen Kanal oder Gruppenchat bei jeder Frage **@Waka** aus dem Menü für Erwähnungen.
- Für eine Anleitung senden Sie im privaten Chat nur `help`. Erwähnen Sie im Kanal oder Gruppenchat @Waka und fügen Sie nur `help` hinzu. Die Anleitung erscheint in der Antwortsprache des Teams (Englisch, Chinesisch, brasilianisches Portugiesisch oder Deutsch), standardmäßig auf Englisch.
- Freigabe- und Anmeldekarten kommen im privaten Chat mit Waka an. Wenn im ursprünglichen Thread ein Hinweis erscheint, senden Sie Waka eine private Nachricht, um die Karte zu erhalten. Kann Waka die Zugriffsrechte für die ursprüngliche Unterhaltung nicht mehr bestätigen, entfallen der Hinweis und weitere Zustellversuche für die ausstehende Karte. Stellen Sie Anfragen zu verbundenen Konten im privaten Chat.
- Erstellen Sie eine [geplante Aufgabe](scheduled-tasks.md) dort, wo Sie das Ergebnis erhalten möchten. Private Chats unterstützen persönliche Aufgaben. Interne Kanäle und Gruppenchats unterstützen Teamaufgaben, deren Ergebnisse im ursprünglichen Thread erscheinen.

## Grenzen

In gemeinsamen Chats kann Waka das Team-Gedächtnis lesen und Fakten für die jeweilige Unterhaltung speichern. Threads desselben Kanals teilen sich ein Kanal-Gedächtnis. Reine Teams-Mitglieder haben weder ein persönliches Gedächtnis noch Zugang zur Konsole. Im Pilotprojekt liest Waka keine Teams-Dateien, Anhänge, Nachrichten ohne Erwähnung oder Kanalverläufe.

## Häufige Irrtümer

Die Verknüpfung der Microsoft-Organisation und das Herunterladen des Pakets gehören zur Einrichtung. Zum Chatten benötigt Ihr Team außerdem die Freischaltung für das Pilotprojekt, die installierte Teams-App und einen konfigurierten Bot.
