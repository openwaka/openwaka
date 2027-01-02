---
id: bank-accounts
title: US-Bankkonten verbinden
summary: Verbinden Sie eine US-Bank, damit Setall Kontostände nennt und Umsätze findet. Setall liest nur und bewegt kein Geld. Wer sie nutzen kann, wohin die Daten gehen und wie Sie sie trennen.
---

## Überblick

Mit einer verbundenen US-Bank kann Setall:

- **Konten auflisten.** Name, Art, Währung und die letzten Ziffern jedes Kontos, das Sie ausgewählt haben.
- **Kontostände lesen.** Den aktuellen Kontostand und, wenn die Bank ihn nennt, den verfügbaren Betrag. Bei Kreditkarten und Krediten steht dort der geschuldete Betrag.
- **Umsätze lesen.** Datum, Name, Betrag, Eingang oder Ausgang, eine Kategorie und ob die Zahlung noch vorgemerkt ist.

Setall liest nur. Setall kann kein Geld senden, keine Rechnung bezahlen und bei Ihrer Bank nichts ändern.

## Verfügbarkeit und Voraussetzungen

Die Funktion ist in der Beta-Phase und für ausgewählte Teams verfügbar. Wenn unter **Integrationen** kein Plaid erscheint, hat Ihr Team sie noch nicht.

Sie brauchen Online-Banking bei einer Bank in den USA. Die Verbindung läuft über Plaid, einen Dienst, den viele Finanz-Apps nutzen. Sie melden sich auf der Seite von Plaid oder Ihrer Bank an. Setall sieht Ihre Bank-Anmeldedaten nie.

## Verwendung

1. Öffnen Sie unter **Integrationen** Plaid und wählen Sie Konto hinzufügen, oder schreiben Sie im Chat: „Verbinde meine Bank.“
2. Vergeben Sie einen Namen. Lassen Sie es bei **Nur ich**, außer das ganze Team soll sie nutzen.
3. Lesen Sie, was Setall sehen kann, gehen Sie weiter zu Plaid, melden Sie sich bei Ihrer Bank an und wählen Sie die Konten aus. Die Seite von Plaid ist auf Englisch.
4. Fragen Sie im Chat:
   - „Wie hoch ist der Stand unseres Girokontos?“
   - „Wie viel haben wir im November für Software ausgegeben?“
   - „Welche Zahlungen sind noch vorgemerkt?“

Lesen läuft ohne Nachfrage. Wenn Setall jedes Mal fragen soll oder Sie ein Tool ausschalten möchten, öffnen Sie unter Integrationen im Konto **Tools**.

Verlangt die Bank eine neue Anmeldung, schickt Setall Ihnen einen Link. Ihre Einstellungen bleiben erhalten.

Zum Beenden öffnen Sie das Konto unter **Integrationen** und wählen Trennen. Das beendet auch die Verbindung bei Plaid. Sie endet ebenfalls, wenn der Inhaber eines privaten Kontos das Team verlässt oder das Team gelöscht wird.

## Grenzen

- **Wer sie nutzen kann.** Eine neue Bank ist privat, außer Sie wählen das Team. Wenn Sie [das Konto teilen](connected-accounts.md), können diese Personen nach jedem ausgewählten Konto fragen, auch nach den Umsätzen. Fragen Sie in einer Gruppe oder einem Kanal, können alle dort die Antwort lesen.
- **Wohin die Daten gehen.** Wenn jemand fragt, gehen die nötigen Kontostände und Umsätze an den Anbieter des KI-Modells und bleiben in dieser Unterhaltung. Eine weitere Kopie speichert Setall nicht. Siehe [Daten und Datenschutz](data-and-privacy.md).
- Setall erhält nie vollständige Kontonummern oder Bankleitzahlen.
- Umsätze reichen höchstens zwei Jahre zurück. Manche Banken liefern weniger. Direkt nach dem Verbinden kann es einige Minuten dauern, bis sie erscheinen.
- Kontostände lassen sich pro Bank nur wenige Male pro Stunde lesen. Ist das Limit erreicht, versuchen Sie es später erneut.
- Eine vorgemerkte Zahlung kann sich noch ändern oder verschwinden.
- Setall überwacht Ihre Bank nicht. Eine [geplante Automatisierung](scheduled-tasks.md) kann zu festen Zeiten nachsehen.
- Bankdaten lassen sich nicht als Live-Daten in einem Dokument oder einer Site anzeigen.

## Häufige Irrtümer

- „Setall könnte versehentlich Geld überweisen.“ Das ist nicht möglich. Die Verbindung enthält keine Zahlungen oder Überweisungen.
- „Meine Admins sehen meine Bank.“ Ein privates Konto sieht nur, wer es verbunden hat.
- „Es funktioniert mit jeder Bank.“ Nur US-Banken, die Plaid unterstützt, lassen sich verbinden.
- „Das ersetzt eine Buchhaltungssoftware.“ Setall beantwortet Fragen zu dem, was die Bank zeigt. Bücher führt Setall nicht.
