---
id: channel-slack
title: Waka in Slack
summary: Waka zu Slack hinzufügen, Kanäle finden, Nachrichten und Dateien lesen, Beiträge posten, in einem bestimmten Thread antworten und Direktnachrichten an Kollegen freigeben.
source: 4a7939f49f37
---

## Überblick

Vollmitglieder können Waka direkt schreiben, ihn in einem Kanal mit @ erwähnen oder in einem Thread antworten, dem er folgt. In Kanälen und Gruppennachrichten teilen Teammitglieder standardmäßig den Kontext eines Threads. Sie können schon vor Wakas erster Antwort Details ergänzen.

Bei einer neuen @Erwähnung außerhalb eines Threads kann Waka bis zu 20 Nachrichten der letzten 24 Stunden einbeziehen (bei manchen Installationen 15 pro Minute). Fragen Sie nach früheren Nachrichten, Threads, Bildern und Dateien. Waka kann Dateien mit bis zu 100 MB pro Datei empfangen, lesen und senden.

Beim Beitritt begrüßt Waka den Kanal mit einem kurzen Überblick darüber, wobei er helfen kann (Konnektoren, Docs, Skills, Gedächtnis, Recherche und Dateien sowie geplante Aufgaben), und nennt in verifizierten internen Kanälen mit aktivierten Teamkonten auch bereits verbundene Team-Tools. Öffnet ein Vollmitglied zum ersten Mal einen leeren Direktchat mit Waka, schickt er eine Begrüßung mit Beispielen und den bereits verbundenen Team-Tools. Wer Waka installiert, erhält danach eine Begrüßung per Direktnachricht; auch auf die erste Direktnachricht eines Vollmitglieds kann Waka mit einer kurzen Begrüßung reagieren. Jede Person wird nur einmal begrüßt. Er nutzt die Antwortsprache des Teams; steht sie auf Automatisch, folgt er der Kontosprache der einladenden Person (oder der Person, die den Direktchat öffnet), dann der eines Team-Admins und sonst Englisch. Wenn eine andere Person einem Kanal beitritt, in dem Waka bereits ist, reagiert Waka auf die Beitrittsmeldung mit einem Winken. Schreiben Sie `help` per Direktnachricht, um Anleitungen und Links kostenlos und auch ohne Guthaben zu erhalten; auch die Begrüßungen und die Beitrittsreaktion kosten nichts. In Kanälen wird `help` wie jede andere Nachricht an Waka weitergegeben, damit der Gesprächskontext erhalten bleibt.

## Verfügbarkeit und Voraussetzungen

- Slack muss für Ihre Installation eingerichtet sein (auf openwaka.com ist es das). Andernfalls führt Chat-Apps es als nicht eingerichtet auf.
- Zum Verbinden brauchen Sie in Slack die Berechtigung, Apps zu installieren. In einem bestehenden Team können nur Admins Slack verbinden oder trennen. Mitglieder sehen den Verbindungsstatus.
- Ein Slack-Workspace wird mit einem Team verbunden und ein Team mit einem Workspace.
- Es gibt keinen Verknüpfungscode. Waka prüft Ihr Slack-Profil: Stimmt die verifizierte E-Mail-Adresse mit einem Konto im Team überein, nutzt Waka dieses Konto. Andernfalls entsteht bei einem vollwertigen Mitglied des Workspaces mit der ersten Direktnachricht oder @-Erwähnung eine Nur-Slack-Mitgliedschaft im Team.
- Slack-Apps, die vor einigen neueren Funktionen eingerichtet wurden, haben diese erst, wenn ein Admin die Slack-Einstellungen der App aktualisiert (und Slack bei später ergänzten Berechtigungen einmal neu verbindet): die Begrüßung, wenn Waka zu einem Kanal hinzugefügt wird, die Begrüßung beim ersten Öffnen des Direktchats, die Wink-Reaktion beim Beitritt neuer Mitglieder und die Agent-Funktionen von Slack (das Agent-Badge, Startvorschläge in Direktnachrichten, den Live-Arbeitsstatus und die Stopp-Schaltfläche während einer Antwort). Direktnachrichten, @-Erwähnungen und verfolgte Threads funktionieren so oder so.

## Verwendung

Admins können das [Kanalmodell](model-selection.md) festlegen. Für eine Antwort gibt es `!fast` und `!deep`.

1. Klicken Sie auf der Slack-Seite von Waka auf „Zu Slack hinzufügen“. [Ein Konto ist nicht nötig](who-can-use-waka.md): Waka meldet Sie an, richtet Ihr Team ein und verbindet Slack für alle. Admins können auch Waka im Webchat bitten oder „Chat-Apps“ nutzen. Bestätigen Sie innerhalb von 30 Minuten im selben Browser. Fragen Sie Waka bei Bedarf nach Ihren Admins.
2. Nach der Installation oder unter **Kanäle verwalten → Zu Channels hinzufügen** können Admins öffentliche Channels suchen oder alle auswählen (geteilte Channels einzeln), [Waka bitten, einem öffentlichen Kanal beizutreten](slack-channel-management.md), oder `/invite @Waka` verwenden (auch für private Channels). Direktnachrichten brauchen keine Einladung.
3. Vollmitglieder des Workspaces, die zum Team gehören, können die jüngste laufende Antwort im Thread mit **Stopp** oder der Nachricht `!stop` abbrechen. Im Direktchat können nur Sie Ihre Antwort stoppen. Waka nennt die Person, die gestoppt hat. Geplante Aufgaben laufen weiter.
4. Nach jeder Nachricht, Datei oder Begrüßung von Waka können Sie 7 Tage lang ohne @Erwähnung im Thread antworten. Vollmitglieder können automatische Antworten in einem Kanal-Thread mit `!mute` für 7 Tage pausieren. Erwähnt ein Mitglied @Waka erneut, geht es mit dem bisherigen Kontext weiter. Beide Befehle sind kostenlos.
5. Freigaben und Anmeldelinks finden Sie in Ihren Direktnachrichten. Antworten und [geplante Ergebnisse](scheduled-tasks.md) gehen standardmäßig in den ursprünglichen Thread oder Direktchat.
6. Bitten Sie Waka im Direktchat oder Kanal „Poste diese Zusammenfassung in #vertrieb“. Oder fügen Sie einen Slack-Nachrichtenlink ein und bitten Sie „Antworte in diesem Thread“. In einem anderen Kanal oder Thread fügt Waka Ihren Namen hinzu, sofern er verfügbar ist. Falls eine Freigabe nötig ist, prüfen Sie den Zielthread und den Entwurf in Ihrer Direktnachricht. Waka muss im Kanal sein. In privaten oder geteilten Kanälen müssen auch Sie Mitglied sein. Externe können nur im aktuellen Kanal posten lassen, wenn neue Beiträge automatisch veröffentlicht werden.
7. Fragen Sie „In welchen Kanälen bist du?“ oder „Fasse #vertrieb täglich zusammen.“ In verifizierten internen Slack-Chats können Aufgaben Nachrichten und Dateien ihres Zielkanals lesen. Private und geteilte Kanäle listet und liest Waka nur im jeweiligen Kanal oder in Ihrer Einzel-Direktnachricht mit Waka, damit deren Nachrichten und Dateien nicht in andere Kanäle gelangen. Sie müssen diesen Kanälen selbst angehören. Für Aufgaben gilt dasselbe. Um weitere Kanäle aufzulisten oder zu lesen, denen Waka beigetreten ist, muss die Person, die die Aufgabe erstellt hat, ein verifiziertes Workspace-Mitglied sein. In Ihrer Direktnachricht mit Waka kann Waka frühere Unterhaltungen dort nachschlagen, etwa den Bericht vom letzten Monat. Wenn Waka einen Kanal lesen soll, nennen Sie ihn. Aufgaben lesen keine Direkt- oder Gruppendirektnachrichten.
8. Probieren Sie „Schick Anna die Zusammenfassung als Direktnachricht.“ Prüfen Sie vor der Freigabe Empfänger und Vorschau. Geben Sie bei Namensgleichheit den Benutzernamen an. Bei Nachrichten an andere Vollmitglieder desselben Workspaces nennt Waka Ihren Namen. Sie können sich auch selbst schreiben. In externen oder ungeprüften Räumen und Räumen mit Gästen kann Waka nur auf direkte Anfrage den aktuellen Kanal lesen, keine Kanäle suchen und keine Direktnachrichten an Kollegen senden. Andere Direktnachrichten kann Waka nicht lesen. Wenn Waka Ihnen eine Nachricht von jemandem aus dem Team übermittelt, können Sie Ihre Antwort zurückschicken lassen. Waka fragt Sie vor dem Versand um Erlaubnis.

Admins können die Verbindung auf der Slack-Karte trennen oder die App in Slack entfernen. Waka antwortet dann nicht mehr und leert den Thread-Cache. Für Direktnachrichten und relevante Threads speichert er bis zu 50 Nachrichten für 30 Tage, einzelne Nachrichten für 7 Tage. Ohne erneute Verbindung löscht Waka innerhalb von 14 Arbeitstagen die Slack-Chats, Auslöser, das Kanalgedächtnis und die reinen Slack-Mitglieder. Verbinden Sie einen anderen Workspace, geschieht dasselbe mit dem bisherigen. Nur Chats von Mitgliedern mit Konsolenzugang bleiben dann erhalten. Eine Neuinstallation aktualisiert den Zugang.

## Grenzen

- In internen Kanälen kann ein eindeutiger `@Name` oder Benutzername eine Benachrichtigung auslösen. Mehrdeutige Namen bleiben einfacher Text, ebenso Namen in Direktnachrichten, Entwürfen zur Freigabe und Slack Connect.
- Verifizierte Direktchats haben Zugriff auf persönliche und gemeinsame Ressourcen. Verifizierte interne Kanäle und Gruppenchats können Teamdateien, Aufgaben, Docs, MCP-Server und Skills verwenden.
- Unter „Chat-Apps“ können Admins **Teamkonten in Slack-Kanälen** deaktivieren. Berechtigte interne Kanäle verwenden dann nur [private Konten](connected-accounts.md) der fragenden Person, und auch für externe Kanäle freigegebene Teamkonten werden deaktiviert. Andere können die Antwort sehen.
- Slack Connect, Räume mit Gästen und ungeprüfte Räume arbeiten standardmäßig mit temporären Dateien. Prüfen Sie Entwürfe, Dateien und neue Docs innerhalb von 24 Stunden per Direktnachricht. Nach der Freigabe kann jeder mit dem Link neue Docs lesen. Geänderte Docs erfordern eine neue Prüfung. **Ablehnen** löscht den Entwurf und unveränderte neue Docs.
- Trennen Sie einen Workspace zuerst vom bisherigen Team. Bei Abbruch oder Fristablauf können Sie es erneut versuchen oder den Webchat nutzen, sofern verfügbar.
- Nur reguläre Workspace-Mitglieder im Team können ohne Erwähnung antworten. Bots und neue Kanalbeiträge ohne @Waka werden ignoriert.
- Nach einer @Erwähnung können Sie noch vor der ersten Antwort Details im Thread ergänzen. Während Waka auf Ihre Freigabe, Antwort oder Anmeldung wartet, können Sie auch ohne @Waka um Änderungen bitten. Die Karte bleibt offen, wenn Sie nur „Ja“ oder „OK“ schreiben oder eine andere Person oder Gruppe erwähnen.
- Reine Slack-Mitglieder haben weder Konsolenzugang noch Adminrechte oder persönliches Gedächtnis. Team- und Kanalgedächtnis bleiben verfügbar. Mit der Anmeldung bei Waka über Slack werden sie reguläre Mitglieder mit Konsolenzugang und persönlichem Gedächtnis.
- Wenn verfügbar, können Admins Slack Connect pausieren oder Teamressourcen zulassen (Antworten und neue Beiträge laufen standardmäßig über private Prüfung). Externe Kanäle nutzen nur Teamkonten und [eigene MCP-Server](custom-mcp-servers.md), die von einem Admin als **External** markiert wurden (standardmäßig deaktiviert), niemals persönliche Konten oder Verbinden/Trennen per Chat.
- Admins können die Prüfung in einem externen Kanal beenden: auf der Prüfkarte **Posten und hier nicht mehr fragen** tippen oder Waka per Direktnachricht bitten. Die Änderung gilt auch nach einer Umbenennung für den ursprünglichen Kanal. Andere Freigaben bleiben bestehen.
- Mit **+ Extern** antwortet Waka automatisch; Externe nutzen erlaubte Teamtools und Guthaben, bestätigen Aktionen, veröffentlichen Docs, aktualisieren Team- und Kanalgedächtnis und verwalten Teamaufgaben (weder Sitz noch Konsolenzugang oder persönliche Konten).
- Zugriffshinweise sind standardmäßig privat. Bei öffentlichen Hinweisen ist nur die erste Ablehnung im Thread öffentlich, weitere sind 10 Minuten lang privat. Hinweise verlängern die Frist zum Folgen nicht.
- Waka sendet seine Vorstellung nur, wenn er selbst einem Kanal beitritt. Tritt eine andere Person einem Kanal bei, in dem Waka ist, reagiert Waka stattdessen mit einem Winken auf die Beitrittsmeldung (Bots, Direktnachrichten, Gruppenchats und pausierte externe Kanäle werden übersprungen). Fehlgeschlagene Begrüßungen oder Reaktionen werden nicht wiederholt.

## Häufige Irrtümer

- Ein Admin verbindet Slack für alle. Es gibt keinen Verknüpfungscode.
- Waka antwortet auf Direktnachrichten, Erwähnungen und Antworten in Threads, an denen er beteiligt ist.
- In Einzelchats und bei ausschließlich persönlichen Konten in Kanälen und Gruppen bleiben Gespräche pro Person getrennt. Das gilt auch für externe Teilnehmende. Nur die anfragende Person kann eine offene Frage beantworten oder eine Aktion freigeben.
- Meldet Slack den Beitritt oder das Öffnen des Direktchats nicht, kann die Begrüßung fehlen. Nachrichten funktionieren trotzdem.
