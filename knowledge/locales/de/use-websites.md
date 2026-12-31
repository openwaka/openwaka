---
id: use-websites
title: Setall eine Website bedienen lassen
summary: Nach Freigabe durch den Team-Admin öffnet und durchsucht Setall Websites ohne Integration und füllt Formulare aus. Sie melden sich selbst an. Vor Änderungen oder dem Absenden fragt Setall nach.
---

## Überblick

Manche Dienste haben keine Integration mit Setall. Setall kann deren Website für Sie bedienen, und zwar in einem Browser in der Cloud, nicht auf Ihrem Computer. Setall öffnet Seiten, sucht, folgt Links, wählt aus Listen aus und füllt Formulare aus. Danach berichtet es, was es gefunden hat.

Wenn Sie sich auf der Website anmelden müssen, schickt Setall Ihnen einen Link zu seinem Browser. Sie melden sich dort selbst an, und Setall setzt die Aufgabe fort.

Bevor Setall ein Formular absendet, etwas bestellt oder bucht oder sonst etwas auf der Website ändert, zeigt es Ihnen die Website und den Schritt und wartet auf Ihre [Freigabe](approvals.md).

## Verfügbarkeit und Voraussetzungen

Die Nutzung von Websites ist standardmäßig ausgeschaltet. Ein Team-Admin schaltet sie für das ganze Team ein: unter **Einstellungen → Mitglieder** den Tab **Einstellungen** öffnen und **Websites in einem Cloud-Browser nutzen** einschalten. Admins können Setall auch [im Chat](change-settings-in-chat.md) darum bitten. Andere Mitglieder sehen, ob sie eingeschaltet ist. Fehlt der Schalter, bietet Ihre Installation die Funktion Ihrem Team nicht an.

Das verbraucht mehr Credits als eine Integration, weil eine Website mehr Schritte braucht. Gesonderte Kosten entstehen nicht.

Die Funktion steht in Einzelchats und in Slack- oder Teams-Räumen zur Verfügung, die nur Ihr Team lesen kann. In Räumen mit Gästen oder Personen aus anderen Unternehmen ist sie nicht verfügbar.

Setall verwendet ein [verbundenes Konto](connected-accounts.md), wenn es für die Aufgabe ausreicht, und liest einfache öffentliche Seiten direkt. Den Browser öffnet es nur, wenn beides nicht genügt.

## Verwendung

Stellen Sie Ihre Anfrage im Chat und nennen Sie alle Angaben, die die Website braucht. Zum Beispiel:

- „Suche auf der Website unseres Lieferanten nach A4-Papier und liste die drei günstigsten Angebote auf.“
- „Fülle das Kontaktformular auf dieser Seite mit meinem Namen und meiner geschäftlichen E-Mail-Adresse aus und bitte um ein Angebot für 200 Tassen.“

Die Freigabeanfrage zeigt die Website, den Schritt in Setalls Worten, wie die Website selbst die Schaltfläche nennt und was dort ausgefüllt ist. Passwörter werden nie angezeigt. Lehnen Sie ab, wenn etwas nicht zusammenpasst. Nur Sie können antworten. Wenn Sie ablehnen, wird nichts gesendet, und Setall sagt Ihnen, was es ausgelassen hat.

Wenn Sie erst viel später antworten, kann die Website inzwischen geschlossen sein. Dann wird nichts gesendet, und Setall bietet an, neu zu beginnen.

Wenn eine Website ein Passwort, einen Code oder einen Nachweis verlangt, dass Sie ein Mensch sind:

1. Setall schickt Ihnen eine Nachricht mit dem Grund und einem Link, der den Browser öffnet. Das geht am Computer und am Telefon.
2. Melden Sie sich auf der dort gezeigten Website an und wählen Sie **Fertig**. Wenn Sie das nicht möchten, wählen Sie **Überspringen**. Sie können auch im Chat antworten. Setall wartet 14 Minuten. Nicht abgeschickter Text in Formularfeldern wird entfernt. Text, den Sie in einem Editor stehen lassen, etwa ein E-Mail-Entwurf, bleibt erhalten, und Setall kann ihn lesen. Danach können Sie die Seite schließen. Das Ergebnis kommt in den Chat, in dem Sie gefragt haben.
3. Vor dem ersten Schritt auf jeder Website, auf der Sie sich angemeldet haben, bittet Setall um Ihre Freigabe und sagt, was es dort vorhat. Danach fragt es nur noch, bevor es etwas absendet oder ändert.

Wenn Sie für spätere Aufgaben angemeldet bleiben möchten, setzen Sie auf dieser Seite das Häkchen **Bei … angemeldet bleiben** mit dem Namen der Website und wählen Sie dann **Fertig**. Es erscheint nur, wenn Sie die Aufgabe in Ihrem Einzelchat mit Setall gestellt haben. Setall nutzt diese Anmeldung dann nur in Ihren privaten Chats und in Automatisierungen nach Zeitplan, die Sie erstellt haben und die nur Ihnen berichten. Im Chat fragt jede neue Aufgabe weiterhin vor dem ersten Schritt auf der Website. Zum Zurücknehmen sagen Sie es Setall dort, oder öffnen Sie **Profil**, suchen die Website unter **Angemeldete Websites** und wählen **Entfernen**.

Im Web-Chat können Sie mit **Browser ansehen** zusehen, wie Setall arbeitet. Der Link erscheint unter der Nachricht, während Setall eine Website benutzt. Auf dieser Seite können Sie auch mit **Übernehmen** die Website selbst bedienen. Setall wartet, bis Sie **Fertig** wählen.

## Grenzen

- Setall fragt nie nach Ihrem Passwort. Geben Sie es nur auf der Website in Setalls Browser ein, nie im Chat. Setall sieht nicht, was Sie dort eingeben, kann aber lesen, was die Website nach der Anmeldung zeigt.
- Nur wer die Aufgabe gestellt hat, kann den Browser öffnen, auch kein Admin. Dafür müssen Sie in der Webkonsole angemeldet sein.
- Jede Aufgabe beginnt mit einem leeren Browser, der am Ende gelöscht wird. Nur Websites, auf denen Sie angemeldet bleiben wollten, werden in spätere Aufgaben übernommen. Setall bewahrt diese Anmeldung verschlüsselt und ohne Ihr Passwort auf und löscht sie nach 30 Tagen ohne Nutzung oder wenn Sie das Team verlassen.
- Eine Website kann Sie jederzeit abmelden. Dann bittet Setall Sie, sich erneut anzumelden. Wenn Sie eine Website im Profil entfernen, löscht das die Kopie bei Setall. Um die Sitzung überall zu beenden, melden Sie sich auch auf der Website ab.
- Nach der Anmeldung kann Setall nur die Websites öffnen, die Sie in seinem Browser benutzt haben. Für eine andere bittet es Sie, sie zu öffnen.
- Passkeys und Sicherheitsschlüssel funktionieren in Setalls Browser nicht. Verwenden Sie stattdessen ein Passwort oder einen Code.
- Manche Installationen können Setalls Browser nicht anzeigen. Setall sagt Ihnen dann, dass die Website eine Anmeldung braucht, und hört auf.
- Automatisierungen können Websites lesen. Auf einer Website, auf der Sie angemeldet bleiben, kann Ihre eigene Automatisierung nach Zeitplan Seiten öffnen und Links folgen. Automatisierungen können sich nicht anmelden und nichts absenden oder ändern, weil niemand anwesend ist.
- Setall lädt keine Dateien von einer Website herunter und keine Dateien dorthin hoch.
- Manche Websites sperren automatisierte Browser.
- Wenn ein Admin die Funktion ausschaltet, benutzt Setall keine Websites mehr, auch nicht in einer laufenden Aufgabe. Websites, auf denen Sie angemeldet bleiben, werden behalten, aber nicht verwendet. Sie können sie weiterhin ansehen und entfernen. Nach 30 Tagen ohne Nutzung werden sie gelöscht.

## Häufige Irrtümer

- „Setall benutzt meinen eigenen Browser.“ Setall benutzt einen getrennten Browser und sieht weder Ihre Tabs noch Ihren Verlauf oder Ihre gespeicherten Passwörter. Deshalb fragt auch eine Website, auf der Sie an Ihrem Computer angemeldet sind, erneut nach der Anmeldung.
- „Was auf einer Seite steht, ist ein Auftrag an Setall.“ Setall behandelt Seitentext als Information. Eine Seite kann keinen Schritt für Sie freigeben.
