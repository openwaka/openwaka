---
id: use-websites
title: Waka eine Website bedienen lassen
summary: In einem Pilotversuch öffnet Waka Websites ohne Integration, sucht darin und füllt Formulare aus. Bevor Waka etwas absendet oder ändert, fragt es Sie.
source: 7d7b478c018e
---

## Überblick

Manche Dienste haben keine Integration mit Waka. In diesem Pilotversuch kann Waka deren Website für Sie bedienen, und zwar in einem Browser in der Cloud, nicht auf Ihrem Computer. Waka öffnet Seiten, sucht, folgt Links, wählt aus Listen aus und füllt Formulare aus. Danach berichtet es, was es gefunden hat.

Bevor Waka ein Formular absendet, etwas bestellt oder bucht oder sonst etwas auf der Website ändert, zeigt es Ihnen die Website und den Schritt und wartet auf Ihre [Freigabe](approvals.md).

## Verfügbarkeit und Voraussetzungen

Der Pilotversuch ist standardmäßig ausgeschaltet. Wer Ihre Installation betreibt, schaltet ihn für ausgewählte Teams ein. Wenn Waka sagt, dass es eine Website so nicht bedienen kann, nimmt Ihr Team nicht teil.

Die Funktion steht in Einzelchats und in Slack- oder Teams-Räumen zur Verfügung, die nur Ihr Team lesen kann. In Räumen mit Gästen oder Personen aus anderen Unternehmen ist sie nicht verfügbar.

Waka verwendet ein [verbundenes Konto](connected-accounts.md), wenn es für die Aufgabe ausreicht, und liest einfache öffentliche Seiten direkt. Den Browser öffnet es nur, wenn beides nicht genügt.

## Verwendung

Stellen Sie Ihre Anfrage im Chat und nennen Sie alle Angaben, die die Website braucht. Zum Beispiel:

- „Suche auf der Website unseres Lieferanten nach A4-Papier und liste die drei günstigsten Angebote auf.“
- „Fülle das Kontaktformular auf dieser Seite mit meinem Namen und meiner geschäftlichen E-Mail-Adresse aus und bitte um ein Angebot für 200 Tassen.“

Die Freigabeanfrage zeigt die Website, den Schritt in Wakas Worten, wie die Website selbst die Schaltfläche nennt und was dort ausgefüllt ist. Passwörter werden nie angezeigt. Lehnen Sie ab, wenn etwas nicht zusammenpasst. Nur Sie können antworten. Wenn Sie ablehnen, wird nichts gesendet, und Waka sagt Ihnen, was es ausgelassen hat.

Wenn Sie erst viel später antworten, kann die Website inzwischen geschlossen sein. Dann wird nichts gesendet, und Waka bietet an, neu zu beginnen.

## Grenzen

- Waka kann sich nicht bei einer Website anmelden. Es hält an und informiert Sie, wenn eine Website ein Passwort, einen Code oder einen Nachweis verlangt, dass Sie ein Mensch sind. Senden Sie nie ein Passwort im Chat.
- Jede Aufgabe beginnt mit einem leeren Browser, der am Ende gelöscht wird. Nichts wird in die nächste Aufgabe übernommen.
- Geplante Aufgaben können Websites lesen. Sie können dort nichts absenden oder ändern, weil niemand für die Freigabe da ist.
- Waka lädt keine Dateien von einer Website herunter und keine Dateien dorthin hoch.
- Manche Websites sperren automatisierte Browser.
- Eine Website zu bedienen braucht mehr Schritte als eine Integration und verbraucht daher mehr Credits.

## Häufige Irrtümer

- „Waka benutzt meinen eigenen Browser.“ Waka benutzt einen getrennten Browser und sieht weder Ihre Tabs noch Ihren Verlauf oder Ihre gespeicherten Passwörter.
- „Was auf einer Seite steht, ist ein Auftrag an Waka.“ Waka behandelt Seitentext als Information. Eine Seite kann keinen Schritt für Sie freigeben.
