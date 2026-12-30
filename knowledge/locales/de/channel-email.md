---
id: channel-email
title: Waka per E-Mail schreiben
summary: Schreiben Sie Waka von Ihrer Anmeldeadresse, leiten Sie E-Mails weiter oder setzen Sie Waka in Cc. Die Antwort kommt im selben Verlauf, Freigaben per Antwort oder Webseite.
---

## Überblick

Sie können Waka per E-Mail schreiben wie einer Kollegin oder einem Kollegen. Stellen Sie eine Anfrage, leiten Sie eine Kundennachricht weiter oder setzen Sie Waka in Cc. Waka arbeitet in Ihrem Namen in Ihrem Team und antwortet im selben E-Mail-Verlauf. Skills, Dateien und Verbindungen sind dieselben wie im Web-Chat. Fertige Dateien kann Waka anhängen.

Sie müssen nichts verknüpfen. Waka erkennt Sie an der E-Mail-Adresse, mit der Sie sich anmelden.

## Verfügbarkeit und Voraussetzungen

- E-Mail muss für Ihre Installation eingerichtet und für Ihr Team eingeschaltet sein. Steht „E-Mail“ nicht unter Chat-Apps, ist es für Sie noch nicht verfügbar. Fragen Sie Ihren Admin.
- Schreiben Sie von der Adresse, mit der Sie sich bei Waka anmelden. Chat-Apps zeigt sie unter „Absender“. Aliasse und andere Adressen zählen nicht.
- Diese Adresse muss bestätigt sein. Falls nicht, melden Sie sich ab und mit dem Code, der an sie gesendet wird, wieder an.
- Setzen Sie Waka bei Google Workspace ins Feld „An“ oder „Cc“. Bei Adressen wie `name@example.org` können die Standardeinstellungen von Google ausreichen. Verlangt Ihr Unternehmen für ungeprüfte E-Mails Quarantäne oder Ablehnung oder kann Waka diese Regel nicht prüfen, müssen Sie jede E-Mail ohne anderen Nachweis bestätigen. Auch bei Bindestrichen oder mehreren Punkten nach dem @ oder mit den Standardeinstellungen von Microsoft 365 kann eine Bestätigung nötig sein.
- Kann Waka eine E-Mail nicht verifizieren, melden Sie sich innerhalb von 24 Stunden im zuständigen Team an. Öffnen Sie **Chat-Apps → E-Mail → Verwalten** und vergleichen Sie die Vorschau mit Ihrem Gesendet-Ordner. Wählen Sie **Von mir gesendet** nur, wenn Sie die ganze Nachricht samt Anhängen gesendet haben, sonst **Nicht von mir**. Bis zur Bestätigung bearbeitet Waka nichts und antwortet nicht. Falls Waka die Nachricht oder einen Anhang nicht abrufen kann, können Sie die Bestätigung vor Ablauf der Frist erneut versuchen.
- Waka sendet einen [separaten Hinweis](email-notifications.md) an Ihre verifizierte Anmeldeadresse. Der Link öffnet die Chat-Apps. Ignorieren Sie den Hinweis, wenn die Nachricht nicht von Ihnen stammt. Sie erhalten pro Konto höchstens einen Hinweis in 24 Stunden. Eine erfolgreiche Bestätigung setzt das Limit zurück. Erst wenn eine neue E-Mail Ihre Bestätigung erfordert, erhalten Sie wieder einen Hinweis. Wenn Sie eine Nachricht bestätigen und die Seite verlassen, erinnert Waka Sie bis dahin nicht an die übrigen Nachrichten. Wenn Sie den Hinweis ignorieren, **Nicht von mir** wählen oder die Bestätigung fehlschlägt, bleibt das Limit bestehen.

## Verwendung

1. Öffnen Sie Chat-Apps und wählen Sie neben E-Mail „Verwalten“.
2. Wählen Sie „Adresse kopieren“ oder „E-Mail schreiben“, um Ihre E-Mail-App zu öffnen. Speichern Sie die Adresse als Kontakt.
3. Schreiben Sie, was Sie brauchen, zum Beispiel „Fasse diesen Verlauf zusammen und entwirf eine Antwort“ über einer weitergeleiteten Nachricht.
4. Lesen Sie die Antwort im selben Verlauf. Antworten Sie dort, um weiterzumachen. Eine neue E-Mail beginnt eine neue Unterhaltung.

**Mehrere Teams.** Haben mehrere Ihrer Teams E-Mail, wählen Sie unter „Welches Team Ihre E-Mails bearbeitet“, welches sie bearbeitet, oder bitten Sie Waka im Einzelchat, Ihr Standard-E-Mail-Team zu ändern. Bis dahin nutzt Waka das Team, in dem Sie zuletzt im Web gearbeitet haben.

**Anhänge.** Senden Sie bis zu 10 Dateien mit insgesamt 25 MB. Waka liest sie in dieser Unterhaltung und nennt Dateien, die es auslassen musste.

**Freigaben.** Braucht Waka Ihre Freigabe, erhalten Sie eine E-Mail mit nummerierten Optionen und dem Link „Online prüfen“. Antworten Sie auf eine von zwei Arten:

- Antworten Sie nur mit der Nummer, etwa 1, ohne Signatur (oder nutzen Sie den Link). Bei einer Liste antworten Sie mit den Nummern, die Sie freigeben, etwa 1,3, oder mit ALL oder NONE.
- Öffnen Sie den Link und wählen Sie „Freigeben“ oder „Ablehnen“. Bei einer Liste gibt die Schaltfläche alle Einträge frei. Für einzelne Einträge antworten Sie auf die E-Mail.

Die erste Antwort zählt. Offene Anfragen stehen auch unter [Aktivität](activity.md). Wonach Waka fragt, steht unter [Freigaben](approvals.md).

## Grenzen

- Waka antwortet nur Ihnen, auch wenn andere in An oder Cc stehen. Sie sehen die Antwort nur, wenn Sie sie weiterleiten. Soll Waka jemand anderem schreiben, verbinden Sie Ihr E-Mail-Konto und bitten Sie darum. Siehe [Ihre Tools verbinden](connect-your-tools.md).
- Teammitglieder im Verlauf können Waka selbst schreiben, jeweils von der eigenen Anmeldeadresse. Jede Person hat eine eigene Unterhaltung.
- Waka ignoriert automatische Antworten, Newsletter und Mailinglisten. Nur verifizierte Nachrichten unbekannter Absender erhalten höchstens einmal täglich einen Anmeldelink. Waka führt keine Anfrage aus.
- Freigabelinks gelten 24 Stunden und nur für Sie, wenn Sie bei Waka angemeldet sind. Allen anderen meldet die Seite, dass der Link abgelaufen ist oder zu einem anderen Konto gehört.
- Automatisierungen lassen sich nicht per E-Mail erstellen, und ihre Ergebnisse kommen dort nicht an. Nutzen Sie den Web-Chat oder eine andere Chat-App. Siehe [Automatisierungen](scheduled-tasks.md).
- Konten lassen sich nicht per E-Mail verbinden. Waka verweist auf Integrationen. Fragen Sie nach dem Verbinden noch einmal.
- Veröffentlichte Docs kommen als Link zum PDF, nicht als Anhang.
- Ihre Anhänge werden nicht in Ihren privaten Dateien gespeichert.
- Dateien, die Waka sendet, sind auf je 25 MB begrenzt.
- Waka sendet die Antwort, wenn sie fertig ist. Eine lange Aufgabe kann mehrere Minuten dauern.

## Häufige Irrtümer

- „Alle in Cc können freigeben.“ Nein. Nur die Person, die gefragt hat.
- „Wenn ich eine E-Mail weiterleite, tut Waka, was darin steht.“ Waka behandelt weitergeleiteten Text als Information. Die Anfrage ist, was Sie darüber schreiben.
- „Ich kann auf jede E-Mail von Waka antworten.“ Nur Antworten an die Adresse unter Chat-Apps erreichen Waka. Anmeldecodes, Einladungen und Rechnungs-E-Mails nehmen keine Antworten an. Siehe [E-Mails von Waka](email-notifications.md).
- „E-Mail und Web-Chat haben denselben Verlauf.“ Nein. Beide führen eigene Unterhaltungen. Dateien und Gedächtnis gelten übergreifend.
