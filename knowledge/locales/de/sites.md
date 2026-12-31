---
id: sites
title: Websites mit Live-Daten
summary: Bitten Sie um eine Website oder ein Dashboard mit Live-Daten aus einem verbundenen Konto, wählen Sie die Felder und erfahren Sie, wann Daten aktualisiert werden oder enden.
---

## Überblick

Eine Website mit Live-Daten ist ein [Online-Doc](online-docs.md), dessen aktuelle Version Daten aus einem verbundenen Konto zeigt. Bitten Sie Setall um eine Website, ein Dashboard oder eine Übersicht, zum Beispiel mit Bestellungen aus Ihrem Shop oder offenen Abschlüssen aus Ihrem CRM. Die Seite aktualisiert ihre Daten, während sie jemand ansieht.

Wer eine Website öffnet, braucht kein Konto bei diesem Dienst. Zu sehen sind nur die Felder, die Sie freigegeben haben, nie das Konto selbst oder seine Anmeldedaten.

Wenn sich Personen anmelden und Daten eingeben sollen, die gespeichert bleiben, bitten Sie um eine [Website mit Anmeldung](sites-with-sign-in.md).

## Verfügbarkeit und Voraussetzungen

Sie können Websites überall veröffentlichen, wo Sie Docs veröffentlichen können. Die Daten müssen aus einem verbundenen Konto, einer [eigenen API](custom-integrations.md) oder einem [eigenen MCP-Server](custom-mcp-servers.md) kommen.

- In jedem verifizierten internen Chat kann eine Website die Konten des Teams nutzen, im Direktchat auch Ihre eigenen. Ein Konto, das ein Teammitglied für Sie freigegeben hat, darf nicht auf einer Website erscheinen.
- Eine neue Website mit Daten aus Ihrem eigenen Konto können zunächst nur Sie und die Team-Admins öffnen. Danach können Sie sie teilen.
- In externen Slack-Räumen, in Räumen mit Gästen und in Automatisierungen lassen sich Live-Daten weder hinzufügen noch ändern. Eine geplante Automatisierung kann den Rest der Seite aktualisieren.

## Verwendung

- „Erstelle eine Website mit den neuesten Bestellungen aus unserem Shop.“ „Baue ein Dashboard mit Live-Daten aus unserem CRM.“ Setall liest das Konto einmal und zeigt eine Karte mit dem Konto, den gelesenen Daten, den Feldern und den Personen mit Zugriff. Ohne Ihre Freigabe wird nichts veröffentlicht. Wenn die Daten aus einem Tabellenblatt stammen, wählen Sie jeweils einen Bereich mit Daten in Zeilen und Spaltennamen in der ersten Zeile. Jede angezeigte oder zur Kundenzuordnung verwendete Spalte braucht einen nicht leeren Textnamen ohne Punkt, der nur einmal vorkommt.
- „Aktualisiere die Daten alle 30 Minuten.“ Standard ist stündlich. Möglich sind 5 Minuten bis ein Tag.
- „Mach das Diagramm größer“ ändert nur die Seite. „Ergänze die Stadt des Kunden“ ändert, was andere sehen. Deshalb fragt Setall erneut.
- Sie finden Ihre Website auf der Seite Docs mit der Kennzeichnung **Website**. Die Zeile unter dem Titel zeigt, wann die Daten zuletzt aktualisiert wurden.
- Mit **Teilen** geben Sie mehr Personen Zugriff. Sie sehen vorher die Felder und bis zu drei Zeilen der sichtbaren Daten und wählen dann **Live-Daten teilen**. Im Direktchat können Sie einzelne Teammitglieder hinzufügen. Die Karte zeigt vorher die Felder.
- Laden Sie die Website als PDF herunter, um die Daten dieses Zeitpunkts zu behalten.

## Grenzen

- Websites mit Live-Daten lesen nur. Sie können keine Formulare senden und im verbundenen Dienst nichts ändern. Werkzeuge mit der Einstellung „Fragen“ oder „Aus“ und kostenpflichtige Abfragen sind ausgeschlossen.
- Die Daten werden aktualisiert, wenn jemand die Seite öffnet oder geöffnet hat, nicht im Hintergrund. Jede Aktualisierung wiederholt dieselbe Abfrage, ein Zeitraum mit festen Daten wandert also nicht mit. Mehr Besucher führen nicht zu mehr Anfragen an den Dienst.
- Antwortet der Dienst nicht, bleiben die letzten Daten stehen und die Seite weist darauf hin, dass sie veraltet sind. Nach sieben Tagen ohne Aktualisierung werden die Daten gelöscht.
- Die Daten verschwinden, wenn das Werkzeug auf „Fragen“ oder „Aus“ gestellt oder die API oder der Server deaktiviert wird. Sie kehren zurück, sobald das rückgängig gemacht ist. Wird das Konto getrennt, verbindet es jemand anderes neu, gibt ein Admin neue Zugangsdaten für die API oder den Server ein oder verlässt die Person, die die Daten freigegeben hat, das Team, bitten Sie Setall, die Daten neu einzurichten. Bis dahin meldet die Seite, dass Live-Daten nicht verfügbar sind.
- Wenn Sie ein Konto selbst neu verbinden, werden seine Sites weiter aktualisiert. Melden Sie sich beim selben externen Konto an, sonst zeigen die Sites die Daten des anderen.
- Nutzt eine Website ein persönliches Konto, kann nur dessen Eigentümer sie mit mehr Personen teilen.
- Wer eine Website öffnen kann, kann alle freigegebenen Felder erhalten, auch solche, die die Seite nicht zeigt. Lassen Sie alles weg, was diese Personen nicht haben sollen.
- Ein Link auf einer Website öffnet sich erst, nachdem Sie die vollständige Adresse bestätigt haben. Eine heruntergeladene PDF-Datei behält ihre Daten, auch wenn Sie das Teilen beenden.
- Frühere Versionen zeigen die Seite ohne Daten. Beim Wiederherstellen bestätigen Sie die Daten, dann liest Setall sie neu.
- Eine Website kann bis zu 10 Datenlisten mit jeweils bis zu 40 Feldern verbinden. Öffnen Sie Websites in einem aktuellen Browser. Chrome, Edge und andere Chromium-Browser benötigen Version 152 oder neuer.

## Häufige Irrtümer

- „Meine Kunden brauchen ein Login für unseren Shop, um die Website zu sehen.“ Sie brauchen nur Zugriff auf die Seite.
- „Eine bereits geöffnete Seite aktualisiert sich weiter, nachdem ich das Teilen beendet habe.“ Nein. Die nächste Aktualisierung wird abgelehnt und die Seite schließt sich für diese Person.
- „Eine Website mit Live-Daten hat eine eigene Webadresse.“ Sie hat die gleiche Art von Link wie jedes Doc. Eine öffentliche Website kann auch Ihre [eigene Domain](online-docs.md) nutzen.
- „Ein Dashboard hat immer Live-Daten.“ Nur, wenn Sie darum bitten. Sonst zeigt es die Zahlen vom Zeitpunkt der Veröffentlichung.
