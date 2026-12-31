---
id: sharepoint
title: Mit SharePoint arbeiten
summary: Verbinden Sie ein Microsoft-Arbeitskonto, damit Setall SharePoint-Dateien findet und liest, Listen und Excel-Tabellen füllt und Links erstellt. Was eine Freigabe braucht und was nicht geht.
---

## Überblick

Mit einem verbundenen SharePoint-Konto arbeitet Setall in den Websites, Dokumentbibliotheken und Listen Ihrer Organisation:

- **Finden.** Websites suchen, eine Website über ihre Adresse öffnen und die Websites auflisten, denen Sie folgen. Dateien nach Name oder Inhalt suchen, in einer Bibliothek oder überall. Die umfassende Suche schließt auch OneDrive-Dateien ein, die Sie öffnen können.
- **Lesen.** Dateien öffnen oder Office-Dokumente als PDF abrufen. Listen lesen, ebenso Arbeitsblätter und Tabellen in Excel-Arbeitsmappen, die in einer Bibliothek liegen.
- **Hinzufügen.** Neue Dateien speichern, Ordner anlegen, Listenelemente hinzufügen oder ändern und Zeilen an eine Excel-Tabelle anhängen.
- **Überschreiben.** Den Inhalt einer Datei ersetzen oder Zellen in einer Arbeitsmappe ändern.
- **Teilen.** Einen Link zum Ansehen oder Bearbeiten einer Datei oder eines Ordners erstellen. Er gilt für Ihre Organisation, nur für Personen, mit denen das Element bereits geteilt ist, oder für alle mit dem Link, wenn Ihre Organisation öffentliche Links erlaubt.

## Verfügbarkeit und Voraussetzungen

Sie brauchen ein Microsoft-Arbeits- oder Schulkonto, das SharePoint in Microsoft 365 öffnen kann. Private Microsoft-Konten und SharePoint-Server, die Ihre Firma selbst betreibt, funktionieren nicht.

Eventuell muss ein Microsoft-Administrator Setall einmal für Ihre Organisation genehmigen. Danach können sich alle dort verbinden. [Ihre Tools verbinden](connect-your-tools.md) erklärt den Genehmigungslink.

Zum Anlegen von Listen ist eine zusätzliche Berechtigung nötig, die standardmäßig aus ist. Sie muss in der App aktiviert werden, über die Sie sich anmelden. Danach verbinden Sie das Konto erneut.

## Verwendung

1. Suchen Sie unter **Integrationen** nach SharePoint und wählen Sie Konto hinzufügen. Lassen Sie es bei **Nur ich**, außer andere sollen es nutzen.
2. Melden Sie sich mit Ihrem Arbeitskonto an und genehmigen Sie den Zugriff.
3. Fragen Sie im Chat. Sie können die Adresse einer Website oder den Link zu einer Datei oder einem Ordner einfügen.
   - „Finde den Plan fürs dritte Quartal auf der Marketing-Website und fasse ihn zusammen.“
   - „Welche Einträge in der Risikoliste sind noch offen?“
   - „Setze die März-Prognose in der Budget-Arbeitsmappe auf 1.200.“
   - „Erstelle für unsere Organisation einen Link zu diesem Ordner, nur zum Ansehen.“

Standardmäßig laufen Lesen, Speichern neuer Dateien, Anlegen von Ordnern und Listen, Ändern von Listenelementen und Anhängen von Tabellenzeilen direkt. Eine Datei ersetzen oder Zellen ändern geht direkt, wenn Sie genau das verlangt haben und es sich rückgängig machen lässt. Sonst fragt Setall nach. Vor einem Freigabelink fragt Setall immer. Das ändern Sie unter Integrationen im Konto unter **Tools**. Siehe [Freigaben](approvals.md).

Die Freigabekarte für einen Link zeigt, ob Personen ansehen oder bearbeiten können und wer den Link nutzen kann. Bei Freigabelinks und Zelländerungen steht dort die ID der Datei, nicht ihr Name. Fragen Sie im Zweifel vor der Freigabe, um welche Datei es geht.

## Grenzen

- Setall sieht, was die verbundene Person sehen kann, und nicht mehr. Wenn Sie [das Konto teilen](connected-accounts.md), erreichen diese Personen oder das ganze Team über Setall dieselben Websites und Dateien, auch solche, die sie selbst nicht öffnen können.
- Setall kann in SharePoint nichts löschen, verschieben, kopieren oder umbenennen. Setall kann auch keine Berechtigungen ändern oder entfernen und keinen Freigabelink zurückziehen. Erledigen Sie das in SharePoint.
- Setall kann keine Websites oder Seiten anlegen, keine Spalten einer bestehenden Liste ändern und keine frühere Version einer Datei wiederherstellen.
- In Word- und PowerPoint-Dateien kann Setall keine einzelne Stelle ändern, sondern nur die ganze Datei ersetzen.
- Das Speichern in SharePoint eignet sich für kleine Dateien, vor allem Text wie Notizen oder CSV. Lassen Sie sich Office-Dokumente und größere Dateien von Setall senden und laden Sie sie selbst hoch.
- Eine neue Datei ersetzt nie eine mit demselben Namen. Setall bricht ab oder speichert unter einem neuen Namen. Nach dem Ersetzen lässt sich der frühere Inhalt nur wiederherstellen, wenn die Bibliothek Versionen aufbewahrt.
- Änderungen an einer Excel-Arbeitsmappe werden sofort gespeichert. Sie schlagen fehl, solange jemand anderes sie gesperrt hat.
- Setall kann SharePoint nicht auf neue oder geänderte Dateien überwachen. Eine [geplante Automatisierung](scheduled-tasks.md) kann zu festen Zeiten nachsehen. Ohne Ihre Freigabe oder diese Tools auf **Auto** erstellt sie keine Freigabelinks, ersetzt keine Dateien und ändert keine Zellen. Sie können [vorab freigeben](automation-approvals.md), dass sie eine bestimmte Datei oder Arbeitsmappe aktualisiert oder einen Freigabelink erstellt. In Ihrem privaten Chat kann ein Lauf auch nachfragen.

## Häufige Irrtümer

- „Mit der Genehmigung des Administrators kann Setall jede Website öffnen.“ Die Genehmigung erlaubt nur das Verbinden. Jedes Konto öffnet weiterhin nur, was sein Inhaber öffnen kann.
- „Setall kann alte Dateien aufräumen.“ Setall kann sie auflisten, löschen müssen Sie sie in SharePoint.
- „Das SharePoint-Konto ist dasselbe wie das Lesen von Dateien in Teams.“ [Teams](channel-teams.md) liest in einem Chat geteilte Dateien mit einer eigenen Berechtigung.
