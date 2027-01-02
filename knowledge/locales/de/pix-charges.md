---
id: pix-charges
title: Pix-Zahlungsanforderungen mit Asaas
summary: Verbinden Sie das Asaas-Konto Ihrer Firma, erstellen Sie im Chat Pix-Zahlungsanforderungen, prüfen Sie den Zahlungsstand und stornieren Sie. Freigaben und Grenzen.
---

## Überblick

Setall erstellt Pix-Zahlungsanforderungen im eigenen Asaas-Konto Ihrer Firma in Brasilien. Sie erhalten ein Bild des QR-Codes und einen Code zum Kopieren, die Sie an Ihren Kunden schicken. Sie können auch fragen, ob eine Zahlungsanforderung bezahlt ist, die neuesten auflisten und eine unbezahlte stornieren. Das Geld geht direkt auf Ihr Asaas-Konto. Setall verwahrt es nie.

## Verfügbarkeit und Voraussetzungen

Dies ist ein begrenzter Test. Wenn Asaas unter Integrationen fehlt, bietet Ihre Installation es Ihrem Team noch nicht an.

- Ihre Firma braucht ein eigenes, freigeschaltetes Asaas-Konto mit einem registrierten Pix-Schlüssel.
- Ein Team-Admin verbindet es einmal. Danach kann das ganze Team es im Webchat, in WhatsApp, Telegram, iMessage und internen Slack-Chats nutzen. Per E-Mail, in Microsoft Teams und in Slack-Kanälen mit externen Personen ist es nicht verfügbar.
- Asaas verlangt für jeden Zahler den Namen und die CPF oder CNPJ.

## Verwendung

1. Ein Admin erstellt in Asaas einen API-Schlüssel nur für Setall, bei dem Auszahlungen über die API ausgeschaltet sind. Wenn Asaas einzelne Berechtigungen anzeigt, muss der Schlüssel Kunden und Zahlungsanforderungen lesen und ändern sowie Kontodaten lesen dürfen, aber keine Überweisungen, Rechnungszahlungen, Pix-Transaktionen oder Handy-Aufladungen.
2. Der Admin öffnet **Integrationen → Asaas → Asaas verbinden**, wählt die Umgebung und gibt den Schlüssel ein. Fügen Sie nie einen Schlüssel in den Chat ein.
3. Schreiben Sie im Chat zum Beispiel: „Fordere von Maria 350 R$ per Pix für Bestellung 1042 an, fällig am Freitag.“ Nennen Sie bei einem neuen Zahler die CPF oder CNPJ.
4. Prüfen Sie die Karte und geben Sie sie frei. Sie zeigt Empfängerkonto, Zahler, Betrag, Fälligkeit und Verwendungszweck. Danach gibt Setall Ihnen den QR-Code und den Code zum Kopieren.
5. Fragen Sie später: „Hat Maria Bestellung 1042 bezahlt?“ oder schreiben Sie: „Storniere die Zahlungsanforderung für Bestellung 1042.“

## Grenzen

- Eine Zahlungsanforderung darf höchstens 5.000 R$ betragen. Ein Admin kann diesen Höchstbetrag auf der Asaas-Seite erhöhen oder senken. Die Seite zeigt immer den geltenden Betrag. Setall lehnt höhere Zahlungsanforderungen ab und nennt den Höchstbetrag.
- Einen Zahler anlegen sowie eine Zahlungsanforderung erstellen oder stornieren braucht immer Ihre Freigabe. Das lässt sich nicht automatisieren. Automatisierungen können nur nachsehen.
- Bei gleichem Zahler, Betrag, Fälligkeitsdatum und gleicher Bestellnummer erhalten Sie die erste Zahlungsanforderung zurück. Für eine zweite nennen Sie eine andere Bestellnummer.
- Wenn Ihr Konto in Asaas keinen nutzbaren Pix-Schlüssel hat, legt Asaas die Zahlungsanforderung an, aber keinen Code. Setall sagt Ihnen das. Registrieren Sie in Asaas einen Pix-Schlüssel und bitten Sie Setall dann um den Code derselben Zahlungsanforderung.
- Wenn Asaas nicht antwortet, sagt Setall, dass das Ergebnis unbekannt ist, und sendet nichts erneut. Lassen Sie es nach einigen Minuten prüfen.
- Alle im Team, die Asaas im Chat nutzen können, sehen Namen der Zahler und Zahlungsanforderungen. Setall zeigt nur die letzten Ziffern einer CPF oder CNPJ.
- Setall meldet einen Zahlungseingang nicht von selbst. Bitten Sie Setall, nachzusehen.
- Setall kann nichts erstatten, überweisen oder abheben, keine Karten- oder Boleto-Zahlungen anfordern, keine Raten und kein Pix Automático einrichten. Nutzen Sie dafür Asaas.
- Beim Trennen wird der Schlüssel in Setall gelöscht. Bereits erstellte Zahlungsanforderungen bleiben in Asaas und können weiter bezahlt werden. Löschen Sie den Schlüssel auch in Asaas.

## Häufige Irrtümer

Ein Screenshot oder Beleg ist kein Zahlungsnachweis. Setall nennt eine Zahlungsanforderung erst bezahlt, wenn Asaas den Geldeingang meldet. Eine Zahlung, die Asaas noch zur Prüfung zurückhält, zählt noch nicht. Eine Stornierung erstattet kein Geld. Sie verhindert nur, dass ein unbezahlter Code noch bezahlt wird.
