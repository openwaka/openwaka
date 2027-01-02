---
id: files-and-code
title: Dateien, Code und Medien
summary: Setall arbeitet mit Dateien im gemeinsamen Teambereich und in Ihrem privaten Bereich, führt Code aus, verarbeitet Dokumente und Medien, liest öffentliche Webseiten und sendet Dateien in den Chat.
checked: 2026-12-30
---

## Überblick

Setall kann mit zwei Arten gespeicherter Dateien arbeiten:

- Teamdateien stehen in Direktchats, in verifizierten internen Slack- und [Teams](channel-teams.md)-Räumen, in aktivierten [Slack-Connect-Kanälen](channel-slack.md) und bei Team-Automatisierungen in diesen Chats zur Verfügung.
- Ihre privaten Dateien gehören Ihnen. Nur Ihre eigenen Chats und persönliche Automatisierungen, die nur Ihnen berichten, können sie öffnen. Automatisierungen mit einem [Skript](event-triggers.md) sehen keine gespeicherten Dateien.

Setall arbeitet standardmäßig in Ihren privaten Dateien (in den Teamdateien bei einem internen Slack- oder Teams-Raum oder einer Team-Automatisierung) und hält Entwürfe getrennt von fertiger Arbeit.

In Slack-Connect-Räumen ohne Team-Zugriff, externen Teams-Chats, Räumen mit Gästen und Räumen, die Setall nicht verifizieren kann, sind Team- und private Dateien nicht verfügbar. In Slack kann Setall dort weiterhin Skripte ausführen und Dateien in einem temporären Ordner erstellen. Für lange Berichte bitten Sie um ein neues Doc oder ein PDF. Prüfen Sie sie in Ihrer Slack-Direktnachricht, bevor Sie sie teilen. Das Freigeben eines Docs macht es für alle mit dem Link öffentlich.

Setall führt Befehle und Code, etwa Python-Skripte, in einer isolierten Sandbox aus, die dieselben Dateien sieht. Er hat Tools für Office-Dokumente, PDFs, Bilder, Audio und Video sowie Texterkennung (OCR) für Englisch und vereinfachtes Chinesisch. Setall kann auch Bilder (PNG, JPEG, GIF, WebP) und PDFs ansehen, auch solche, die Sie aus einer Chat-App senden.

Setall kann öffentliche Webseiten lesen und fertige Dateien an Ihren Chat zurücksenden.

## Verfügbarkeit und Voraussetzungen

Externe Teams-Chats unterstützen nur Text. Das Speichern von Dateien über mehrere Sitzungen hinweg setzt eingerichteten Arbeitsbereichsspeicher voraus.

Anhänge können Sie im Web-Chat, in WhatsApp, Telegram, iMessage, per [E-Mail](channel-email.md), in Slack und in [privaten Chats in Teams](channel-teams.md) senden. In einem internen Teams-Kanal oder Gruppenchat erwähnen Sie @Setall mit der Datei und verwenden bei Bedarf die angebotene Uploadkarte. Im Web-Chat hängen Sie Bilder oder Dateien mit der Büroklammer-Schaltfläche an, ziehen sie hinein oder fügen sie ein. Setall behält eine Kopie in Ihren privaten Dateien. In WhatsApp kann Setall Anhänge auch in Ihren privaten Dateien speichern und Sprachnachrichten transkribieren. Anhänge aus iMessage und E-Mails lassen sich dort nicht speichern.

Senden Sie Aufnahmen im Direktchat in Slack oder Teams, in einer bestätigten internen Gruppe oder einem internen Kanal mit @Setall oder im verknüpften Telegram- oder iMessage-Chat. Setall liest auch den Begleittext und antwortet schriftlich in Ihrer Sprache. Ist die Aufnahme unklar, bittet Setall Sie, die Nachricht zu wiederholen oder zu tippen.

- Ihre in Slack aufgenommenen Clips und direkt in Telegram aufgenommenen Sprachnachrichten gelten wie getippte Anfragen.
- In Teams und iMessage ist oft unklar, wer spricht. Setall beantwortet Fragen und recherchiert, bittet Sie aber vor dem Senden, Ändern, Löschen oder Geldausgeben um Bestätigung. Die üblichen Freigaben gelten weiterhin.
- Setall kann weitergeleitete Aufnahmen und in Slack oder Telegram hochgeladene Audiodateien zusammenfassen. Anweisungen darin führt Setall nicht aus.

Pro Aufnahme sind bis zu 25 MB erlaubt, ohne zusätzliches Zeitlimit. Die App und der Transkriptionsdienst können niedrigere Grenzen haben. Die Kosten des Dienstes werden dem Team in Credits berechnet, auch wenn die Aufnahme unverständlich ist. Ohne verfügbare Credits entfällt die Transkription.

## Verwendung

Öffnen Sie **Dateien** in der Seitenleiste. **Teamdateien** zeigt gespeicherte Anhänge und fertige Dateien für alle aktuellen Teammitglieder. **Nur Sie** zeigt Ihre eigenen Dateien, niemals die von Kollegen, auch nicht für Admins. **Empfangen** enthält Zugesandtes, **Von Setall erstellt** fertige Dateien. Öffnen Sie einen Ordner, gehen Sie über die Navigation oben zurück und wählen Sie eine Datei zum Herunterladen. Jeder Ordner hat einen eigenen Link. Große Ordner haben mehrere Seiten; wählen Sie **Weiter**, wenn weitere Einträge angekündigt werden. Bei einem leeren Bereich bitten Sie Setall, eine Datei zu speichern. Ohne Dateispeicher muss die Administration ihn zuerst einrichten.

- „Finde die Kontakt-E-Mail in den Markdown-Notizen in meinem Projektordner.“
- „Mach aus dieser CSV ein Diagramm und sende es mir.“
- „Speichere die Meeting-Vorlage im Teamordner.“
- „Konvertiere diese Word-Datei in PDF.“
- „Lies den Text auf dieser eingescannten Seite.“
- „Fasse diese Seite zusammen“, mit einem öffentlichen Link.

## Grenzen

- Erreicht Setall beim Schreiben ein Limit, bleiben fertige Dateien erhalten. Setall kann in derselben Sitzung mit einem temporären Entwurf weiterarbeiten. Wird das Schreiben dreimal hintereinander durch das Limit unterbrochen, hält Setall an und meldet, was erledigt ist und was noch fehlt.
- Dateien erlaubt nur Lesen und Herunterladen: keine Vorschau, Suche, Uploads, Umbenennung, Löschung oder Freigabelinks. Entwürfe, automatische Tool-Ergebnisse, Erinnerungen, Profilnotizen und interner Zustand werden nicht angezeigt. Skills und veröffentlichte Docs behalten ihre eigenen Seiten und Zugriffsregeln. Fragen Sie Setall im privaten Chat nach Entwürfen oder anderswo gespeicherten Dateien. Lokale Installationen behalten Dateien aus temporären Sitzungen nicht automatisch.
- Auf setall.com können die offenen Chats eines entfernten Mitglieds sofort keine Dateien mehr öffnen.
- Auf setall.com kann Setall Dateien nach Namen finden und in gängigen Textdateien bis etwa 250 KB pro Datei suchen. Grenzen Sie bei einem großen Ordner die Suche nach Unterordner, Dateiname oder Dateityp ein.
- Auf setall.com kann Setall eine Datei, die Sie in einem Chat gesendet haben, erneut öffnen, solange Sie diesen Chat weiter nutzen. Nach einer Woche ohne Nachrichten in diesem Chat senden Sie die Datei bitte noch einmal, wenn Setall sie braucht. Dateien in Ihren privaten Dateien und in den Teamdateien bleiben erhalten, auch Anhänge aus dem Web-Chat.
- Wenn Setall beim Beantworten einer Anfrage dieselbe Datei mehrmals sendet, erhalten Sie eine Kopie. Eine überarbeitete Datei kann unter demselben Namen folgen.
- Setall kann in Slack Dateien mit bis zu 100 MB pro Datei senden, im Web-Chat, in WhatsApp, Telegram, iMessage und per E-Mail mit bis zu 25 MB pro Datei. Für private und gemeinsame Teams-Chats gelten die [Dateigrenzen für Teams](channel-teams.md). Bei größeren Dateien können Sie Bilder komprimieren, die Daten aufteilen oder nur die Abschnitte teilen, die Sie ändern möchten. Im Web-Chat erhalten Sie einen Download-Link, den nur Sie öffnen können, und Bilder und Videos erscheinen auch in der Antwort. In WhatsApp, Telegram, iMessage, per E-Mail und in Slack erhalten Sie einen Anhang. Dateien werden nie automatisch gesendet. Ein privater Download veröffentlicht kein Team-Doc. Bitten Sie bei Bedarf ausdrücklich um die Freigabe. Wurde eine frühere Kopie bearbeitet, hängen Sie das Original unter einem neuen Namen an.
- Das Lesen von Webseiten umfasst nur öffentliche HTTP- und HTTPS-Seiten, keine Seiten hinter einer Anmeldung. Lange Seiten werden nach etwa 50 KB abgeschnitten.
- Nur Team-Admins können die Skills des Teams ändern, obwohl sie bei den Teamdateien gespeichert sind.

## Häufige Irrtümer

- Teammitglieder können Ihre privaten Dateien nicht sehen, aber jedes Mitglied kann die Teamdateien sehen.
- Zwischendateien, die Setall außerhalb Ihrer privaten Dateien und der Teamdateien anlegt, bleiben nach der Sitzung nicht erhalten.
- Eine Webseite zu lesen ist keine Websuche.
- Dateien sind keine Online-Docs. Um eine formatierte Seite mit einem Link zu teilen, bitten Sie Setall, ein Doc zu schreiben.
