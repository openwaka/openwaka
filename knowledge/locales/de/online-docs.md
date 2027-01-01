---
id: online-docs
title: Online-Docs
summary: Berichte und interaktive Dashboards veröffentlichen, Leserechte festlegen, denselben Link regelmäßig aktualisieren, Dateien herunterladen, Versionen wiederherstellen oder Docs löschen.
---

## Überblick

Wenn Sie um ein Dokument bitten, kann Setall es als Online-Doc veröffentlichen: eine formatierte Seite mit eigenem Link, Inhaltsverzeichnis, Tabellen, Codeblöcken mit Syntaxhervorhebung, Mermaid-Diagrammen und Charts, Bildern und optionalen Dateianhängen zum Download. Setall antwortet mit dem Link im Chat. Interaktive Dashboards bieten Filter, Registerkarten und anklickbare Diagramme. Die erstellende Person oder ein Team-Admin kann es direkt aktualisieren oder öffentlich teilen. Ein Doc mit [Live-Daten](sites.md) oder [Anmeldung](sites-with-sign-in.md) heißt Website.

Einen langen Bericht, eine Recherche oder Analyse veröffentlicht Setall auch ungefragt als Doc, in Direkt- und Team-Chats mit Doc-Unterstützung, und hängt die Datendateien (etwa CSV oder Excel) an das Doc an, sofern Sie keine Datei verlangen. Bei Team-Docs sendet Setall die Dateien zusätzlich im Chat, wenn Sie sich mit Ihrem Chatkonto nicht im Web anmelden können. Bei geplanten Berichten außerhalb des Webchats gilt das, sobald ein Teammitglied keinen Webzugang hat.

Setall kann auch bestehende Team-Docs nach Titel finden, eine veröffentlichte Version in einen Entwurf im Workspace laden, um gezielte Änderungen vorzunehmen, und unter demselben Link eine neue Version veröffentlichen. Jedes Doc behält seine Versionen, kann als HTML heruntergeladen oder als PDF exportiert werden und steht auf der Seite Docs der Web-Konsole.

## Verfügbarkeit und Voraussetzungen

Angemeldete oder verknüpfte Mitglieder können im Web-Chat, in Slack, WhatsApp, Telegram, iMessage und in [privaten oder internen Teams-Chats](channel-teams.md) Docs veröffentlichen und PDFs exportieren. In verifizierten internen Chats können geplante Team-Automatisierungen Team-Docs suchen und lesen, PDFs exportieren und Docs nur für das Team veröffentlichen. Sie dürfen interne Docs ohne persönlichen Eigentümer aktualisieren. Bei Docs von Mitgliedern muss die Person, die die Automatisierung erstellt hat, noch im Team sein und das Doc selbst erstellt haben oder Admin sein. Durch ein Ereignis gestartete Automatisierungen für das Team oder einen Slack-Kanal können nur neue Team-Docs veröffentlichen. Automatisierungen können keine öffentlichen Docs aktualisieren.

Auch in privaten Chats sind neue Docs standardmäßig für **Teammitglieder** sichtbar. Die erstellende Person und Team-Admins können die Freigabe unter **Teilen** ändern oder sie im Direktchat mit Setall einschränken. Vollmitglieder des verbundenen Slack-Workspaces können dem Team über „Mit Slack fortfahren“ beitreten. Über den Link eines Team-Docs öffnet sich dabei der richtige Workspace.

- **Bestimmte Personen** beschränkt den Zugriff auf die erstellende Person, Admins und ausgewählte Teammitglieder. Lassen Sie die Liste leer, wenn nur Sie und die Admins Zugriff haben sollen. Entfernte Personen verlieren den Zugriff sofort. Angemeldete Teammitglieder ohne Zugriff können auf der Seite des Docs **Zugriff anfragen** wählen. Darüber entscheidet die Person, die es erstellt hat (oder die Admins, wenn sie nicht mehr im Team ist), im Chat oder unter **Aktivität**. Beide Seiten sehen dort aktive Anfragen der letzten 14 Tage; nur wer Zugriff bekommt, erhält eine Nachricht oder sieht den Dokumenttitel.
- **Teammitglieder** erlaubt allen angemeldeten Mitgliedern des Teams den Zugriff.
- **Öffentlicher Link** erlaubt allen mit dem Link, die aktuelle Version und künftige Aktualisierungen ohne Anmeldung zu lesen und herunterzuladen. Der Link gilt erst nach **Aktivieren und kopieren**. Bereits geladene Kopien lassen sich nicht zurückrufen.

Beim gehosteten Setall öffnen sich Team-Links und Slack-Vorschauen auf setall.com. Öffentliche Links öffnen sich ohne Sitzung auf setall.ai, auch wenn Sie auf der Hauptseite angemeldet sind. Um ein Doc zu verwalten oder ältere Versionen zu durchsuchen, öffnen Sie es auf der Seite Docs auf setall.com.

## Verwendung

Wenn bei einem öffentlichen Doc unter **Teilen** die Option **Eigene Domain** erscheint, können Ersteller oder Admins eine Domain wie status.example.com hinzufügen. Kopieren Sie die DNS-Einträge zu Ihrem Domainanbieter und wählen Sie innerhalb von zwei Stunden **Erneut prüfen**. Danach müssen Sie die Domain erneut hinzufügen. Das Zertifikat wird automatisch ausgestellt. Sobald die Domain **Online** ist, öffnet sie die neueste Version. Pro Team sind bis zu 20 Domains möglich, jede für genau ein Doc. Wenn Sie den Zugriff einschränken, pausieren alle zugehörigen Domains, bis das Doc wieder öffentlich ist. **Entfernen** trennt eine Domain und lässt den öffentlichen Link bestehen. Domains lassen sich nur in der Web-App verwalten.

- Bitten Sie im Direktchat um ein privates Dashboard mit Kundenfilter, das montags bis freitags morgens unter demselben Link aktualisiert wird. Die persönliche Automatisierung behält die Zugriffsrechte bei.
- Geben Sie für die Freigabe eines neuen Docs an bestimmte Personen Namen oder Team-E-Mail-Adressen an. Nutzen Sie bei gleichen Namen die E-Mail-Adresse.
- „Nur Ana und Leo sollen das Onboarding-Doc öffnen können.“ Sie können auch Personen hinzufügen oder entfernen, ein Doc privat machen oder den öffentlichen Link ein- oder ausschalten. Die Karte zeigt, wer es vorher und nachher öffnen kann. Bitten Sie im Direktchat darum, den Zugriff einzuschränken oder ein eingeschränktes Doc für das Team freizugeben; den öffentlichen Link eines Team-Docs können Sie im Direktchat oder in einem internen Kanal ein- und ausschalten. Prüfen Sie die Live-Daten. Auch künftige Versionen sind öffentlich herunterladbar.
- „Finde das Onboarding-Doc und ergänze einen Abschnitt zur Sicherheit.“ Setall findet das Doc, lädt die aktuelle Version in einen Entwurf im Workspace, bearbeitet es und veröffentlicht unter demselben Link eine neue Version. Ist das Doc öffentlich geteilt, bittet Setall Sie vor dem Veröffentlichen der Aktualisierung um Freigabe.
- „Füge die CSV-Daten als Anhang zum Download bei.“ Setall kann Workspace-Dateien mit der veröffentlichten Version bündeln, sodass Lesende sie direkt aus dem Doc herunterladen können.
- „Sende mir das Onboarding-Doc als PDF.“ Nennen Sie das Doc mit Link oder Titel. Sie können auch eine bestimmte Version anfordern. Passen mehrere Titel, fügen Sie den Link zum gewünschten Doc ein.
- „Benenne das Onboarding-Doc um“, „stelle Version 3 wieder her“ oder „lösche es“. Nur Ersteller und Team-Admins können das anfordern. Prüfen Sie den Titel. Nur Sie können bestätigen. Setall warnt, falls der öffentliche Link ungültig wird.
- Auf der Seite Docs durchsuchen Sie Docs, filtern nach Freigabe oder erstellender Person und sortieren nach Erstellungs- oder Aktualisierungsdatum.
- Öffnen Sie ein Doc, um den Link zu kopieren oder den Versionsverlauf zu sehen. Nutzen Sie für interaktive Inhalte den Link. Downloads speichern eine HTML- oder PDF-Datei. Websites mit Live-Daten können Sie nur als PDF herunterladen. Websites mit Anmeldung lassen sich nicht als Datei speichern.
- Wer das Doc erstellt hat oder Team-Admin ist, kann es auch teilen, umbenennen, wiederherstellen oder löschen. Eine Wiederherstellung fügt eine neue Version hinzu, erhält den Verlauf und ist bei öffentlichen Docs sofort öffentlich. Das Löschen entfernt alle Versionen endgültig. Der Link wird sofort ungültig.

## Grenzen

- Suchen, lesen, bearbeiten und exportieren Sie eingeschränkte Docs im Direktchat. In gemeinsamen Chats und Team-Automatisierungen kann Setall sie weder suchen noch lesen oder exportieren.
- Interaktives HTML darf bis zu 2 MB groß sein. Es läuft in einem isolierten Rahmen mit eingebetteten Stilen, Skripten und Daten. Externe Ressourcen und Formularversand sind gesperrt. Die Daten bleiben wie veröffentlicht, bis eine Automatisierung oder neue Version sie ändert. Das PDF zeigt die Startansicht. Öffnen Sie heruntergeladenes HTML nur aus vertrauenswürdigen Quellen.

- Automatisierungen können Docs weder umbenennen, wiederherstellen, teilen noch löschen. In Slack geht das nur per verifizierter Direktnachricht oder in internen Kanälen ohne private Prüfung. Slack Connect ist ausgeschlossen.
- Bei von Mitgliedern erstellten Docs kann nur die erstellende Person oder ein Team-Admin eine neue Version eines bestehenden Docs veröffentlichen. Die Aktualisierung eines Docs, das gerade öffentlich geteilt ist, wartet auf die Freigabe des anfragenden Mitglieds, weil jede Person mit dem Link die neue Version sofort sieht.
- Wenn Setall ein Markdown-Dokument nicht in 10 Sekunden darstellen kann, bricht es ab. Die bisherige Version bleibt erhalten. Vereinfache die Formatierung oder teile den Bericht in mehrere Dokumente auf.
- Der Markdown-Quelltext darf bis zu 2 MB groß sein. Bilder können HTTPS-Links oder bis zu 32 lokale statische PNG-, JPEG- oder WebP-Dateien sein (zusammen 10 MB, jeweils bis 20 Millionen Pixel, keine Animation). Eine Version kann bis zu 16 Dateianhänge zum Download bündeln (zusammen 10 MB. Unveränderte Aktualisierungen verwenden die Anhänge der vorherigen Version weiter, sofern sie nicht ersetzt oder entfernt werden). Dateien, die Setall erstellt, werden in der Sprache des Docs nach ihrem Inhalt benannt, sofern Sie keinen Namen vorgeben. Von Ihnen hochgeladene Dateien behalten ihren Namen.
- Wenn Quelltext, Bilder und Anhänge unverändert bleiben, erzeugt das erneute Veröffentlichen keine doppelte Version.
- Ein PDF-Export kommt als Datei an, in Teams als Karte und im Web-Chat als Download-Link. In Slack setzen Auflisten, Lesen, Aktualisieren oder Exportieren eines bestehenden Docs eine verifizierte Direktnachricht, einen internen Raum oder einen aktivierten Slack-Connect-Kanal voraus. Der PDF-Export in Slack Connect setzt automatische Antworten voraus. Passt ein Titel auf mehr als ein Doc, fragt Setall, welches gemeint ist. In Teams bitten Sie darum im privaten Chat oder in einem internen Raum.
- Chat-Exporte nutzen das aktuelle Team. Um ein öffentliches Doc aus einem anderen Team herunterzuladen, öffnen Sie dessen Lese-Link.

## Häufige Irrtümer

- In Slack Connect können Externe Docs erstellen und ihre eigenen 180 Tage lang im selben Kanal auch in anderen Threads lesen, ändern und exportieren. Sie sehen weder die Liste noch eingeschränkte Docs. Öffentliche Links erlauben nur das Lesen. Geplante Aufgaben haben die Rechte des Erstellers. Ohne Zuordnung können sie nur neue Docs erstellen. Im Vorschaumodus und in Slack-Räumen mit Gästen oder nicht verifizierten Teilnehmenden sendet Setall neue Doc-Links per Direktnachricht. Melden Sie sich mit Ihrem Teamkonto an, um sie in der Vorschau zu sehen. Die Freigabe der Slack-Prüfung macht die Docs für alle mit dem Link öffentlich und teilt sie im Thread aus der Vorschau. Ein separater Kanalbeitrag macht ein Team-Doc nicht öffentlich. Ändert sich ein Doc nach der Vorschau, postet Setall nichts und bittet per Direktnachricht um eine neue Prüfung. **Ablehnen** löscht nur unveränderte Entwürfe. Läuft die Prüfung nach 24 Stunden ab, entfernt Setall diese Entwürfe bei der nächsten Prüfung oder beim nächsten Klick auf eine Schaltfläche.
- Das Umbenennen eines Docs ändert seinen Link nicht.
- Ein Doc ist keine Datei in Ihren Team- oder privaten Dateien. Es liegt auf der Seite Docs.
