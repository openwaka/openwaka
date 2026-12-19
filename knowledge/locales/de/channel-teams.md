---
id: channel-teams
title: Waka in Microsoft Teams
summary: Wer am Teams-Pilotprojekt teilnehmen kann, wie Sie Waka privat oder in internen Gruppen ansprechen und wo Sie Antworten und Freigabekarten erhalten.
source: d262cb7536a1
---

## Überblick

Beschäftigte eines Pilotteams können Waka eine private Textnachricht senden oder ihn in einem internen Kanal oder Gruppenchat mit @Waka erwähnen. Waka antwortet in derselben Unterhaltung. In einem Kanal bleibt die Antwort im Thread der Frage.

## Verfügbarkeit und Voraussetzungen

Ihr Waka-Team muss ausdrücklich für das Pilotprojekt freigeschaltet sein. Ein Waka-Admin mit der Rolle „Globaler Administrator“ bei Microsoft verknüpft die Microsoft-Organisation unter **Chat-Apps**. Ein Teams-Admin installiert die Waka-App mit dem heruntergeladenen Paket. Der Betreiber muss den Bot so konfigurieren, dass Teams Nachrichten an Waka zustellt. Bei der Installation oder Aktualisierung gibt der Besitzer des Teams oder Gruppenchats alle neuen Nachrichten in den Kanälen dieses Teams bzw. in diesem Chat für Waka frei, auch solche ohne Erwähnung.

Waka gleicht Ihre Identität im Microsoft-Verzeichnis mit den verifizierten Konten im verknüpften Team ab. Berechtigte Beschäftigte ohne passendes Konto erhalten bei der ersten Nutzung eine reine Teams-Mitgliedschaft. Gäste und externe Personen können nicht teilnehmen. Kann Waka die Teilnehmenden einer Unterhaltung nicht verifizieren, werden dort keine Anfragen beantwortet.

## Verwendung

- Schreiben Sie Waka privat oder wählen Sie in einem internen Kanal oder Gruppenchat **@Waka** aus dem Menü für Erwähnungen, um Waka direkt anzusprechen.
- Sobald Waka eine Anfrage beantwortet oder ein geplantes Ergebnis veröffentlicht hat, können bestehende Mitglieder des Waka-Teams im selben Kanal-Thread oder Gruppenchat ohne Erwähnung nachfragen. Die sieben Tage zählen ab Wakas letztem Beitrag dieser Art. Waka kann sich aus dem Gespräch heraushalten. Erwähnen Sie Waka, wenn Sie ihn direkt ansprechen möchten.
- Für eine Anleitung senden Sie im privaten Chat nur `help`. Erwähnen Sie im Kanal oder Gruppenchat @Waka und fügen Sie nur `help` hinzu. Die Anleitung erscheint in der Antwortsprache des Teams (Englisch, Chinesisch, brasilianisches Portugiesisch oder Deutsch), standardmäßig auf Englisch.
- Freigabe- und Anmeldekarten kommen im privaten Chat mit Waka an. Wenn im ursprünglichen Thread ein Hinweis erscheint, senden Sie Waka eine private Nachricht, um die Karte zu erhalten. Kann Waka die Zugriffsrechte für die ursprüngliche Unterhaltung nicht mehr bestätigen, entfallen der Hinweis und weitere Zustellversuche für die ausstehende Karte. Stellen Sie Anfragen zu verbundenen Konten im privaten Chat.
- Erstellen Sie eine [geplante Aufgabe](scheduled-tasks.md) dort, wo Sie das Ergebnis erhalten möchten. Private Chats unterstützen persönliche Aufgaben. Interne Kanäle und Gruppenchats unterstützen Teamaufgaben, deren Ergebnisse im ursprünglichen Thread erscheinen.

## Grenzen

In gemeinsamen Chats kann Waka das Team-Gedächtnis lesen und Fakten für die jeweilige Unterhaltung speichern. Threads desselben Kanals teilen sich ein Kanal-Gedächtnis. Reine Teams-Mitglieder haben weder ein persönliches Gedächtnis noch Zugang zur Konsole. Wenn Sie Waka in einem neuen Kanalbeitrag erwähnen, kann Waka bis zu 20 frühere Beiträge desselben Kanals als Hintergrund heranziehen (insgesamt 8.000 Zeichen). Dazu zählen nur Beiträge, die Waka seit der Installation innerhalb der letzten 24 Stunden erhalten hat. Waka ruft keinen älteren Verlauf ab und behandelt diese Auszüge nicht als Anweisungen. Das Trennen der Teams-Verbindung oder das Löschen des Waka-Teams entfernt die gespeicherten Auszüge. Teams-Dateien und Anhänge sind vom Pilotprojekt ausgenommen.

## Häufige Irrtümer

Die Verknüpfung der Microsoft-Organisation und das Herunterladen des Pakets gehören zur Einrichtung. Zum Chatten benötigt Ihr Team außerdem die Freischaltung für das Pilotprojekt, die installierte Teams-App und einen konfigurierten Bot.
