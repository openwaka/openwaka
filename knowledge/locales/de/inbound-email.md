---
id: inbound-email
title: E-Mails an den Team-Posteingang weiterleiten
summary: Lassen Sie Absender zu und leiten Sie E-Mails weiter oder setzen Sie Waka in CC. Sie erhalten eine private Zusammenfassung im Web-Chat, ohne Ihr Postfach zu verbinden.
source: 90660444b394
---

## Überblick

Leiten Sie ein Angebot weiter oder setzen Sie Waka bei einer Lieferankündigung in CC. Waka fasst Anliegen, Fristen und nächste Schritte zusammen. Wenn Sie die verifizierte Adresse Ihres Teamkontos verwenden, finden Sie das Ergebnis in Ihrem privaten Web-Chat. Für andere Absender erhält der Admin die Zusammenfassung, der den Absender zugelassen hat. Hat diese Person keine Adminrechte mehr, erhält sie ein anderer Team-Admin.

## Verfügbarkeit und Voraussetzungen

Öffnen Sie unter Einstellungen die Seite Team und suchen Sie den Team-Posteingang. Fehlt die Adresse, bitten Sie den Betreiber, den Empfang einzurichten. Erst wenn ein Admin einen Absender zulässt, nimmt Waka E-Mails an. Bei aktiver Abrechnung verbraucht die Verarbeitung Teamguthaben.

## Verwendung

1. Unter Zugelassene Absender können Admins bei leerer Liste **Meine E-Mail zulassen** wählen. Für weitere Absender geben Sie eine Adresse oder eine Domain wie acme.com ein und wählen **Zulassen**. Mit **Entfernen** löschen Sie eine Regel.
2. Wählen Sie **Kopieren** und fügen Sie die Adresse in An oder CC ein. **Test-E-Mail senden** öffnet einen Entwurf in Ihrem E-Mail-Programm. Senden Sie ihn von einer zugelassenen Adresse.
3. Fragen Sie Waka in einem privaten oder bestätigten internen Chat, wer E-Mails senden darf. Ein Admin kann Waka bitten, einen Absender hinzuzufügen oder zu entfernen, und die genaue Änderung auf der Karte bestätigen.

## Grenzen

- Eine Domain gilt für alle Adressen dieser Domain, ohne Subdomains. Entfernen Sie eine einzelne Adresse, gilt eine passende Domainregel weiterhin. Ohne Regeln werden alle E-Mails abgewiesen.
- Bei einer Weiterleitung prüft Waka die Adresse der weiterleitenden Person. Automatische Antworten und No-Reply-Adressen werden ignoriert. Es gibt keine Rückmeldung bei Ablehnung.
- Waka liest bis zu 50.000 Zeichen des Textes und sieht Namen, Typen und Größen der Anhänge. Anhänge werden nicht geöffnet.
- E-Mails können keine Aktionen genehmigen, verbundene Tools nutzen oder Einstellungen ändern. Bitten Sie im Chat um weitere Schritte. Geplante Aufgaben und externe, unbestätigte oder für Gäste zugängliche Räume haben keinen Zugriff auf die Einstellungen.

## Häufige Irrtümer

Zugelassene Absender werden keine Teammitglieder und erhalten keinen Dateizugriff. Waka sieht nur E-Mails an diese Adresse und antwortet nicht an alle Personen in CC.
