---
id: top-ups
title: Aufladen und automatisches Aufladen
summary: So kaufen Team-Admins Guthaben per Karte oder Pix, richten automatisches Aufladen oder eine Pix-Erinnerung mit Limit ein, erhalten Warnungen und finden Rechnungen. Was nach dem Aufladen weitergeht.
---

## Überblick

Mit dem Aufladen fügen Sie dem Guthaben des Teams zwischen den Tarifverlängerungen weiteres Guthaben hinzu. Aufgeladenes Guthaben verfällt nie, und Setall verbraucht es nach dem übertragenen Guthaben und dem Tarif-Guthaben.

Es gibt drei Wege, Guthaben aufzuladen, alle auf der Seite Abrechnung:

- Aufladen: Sie kaufen jetzt ein Aufladepaket.
- Automatisches Aufladen (Teams, die per Karte zahlen): Sie wählen eine Guthabenschwelle, ein Paket und ein Ausgabenlimit pro Abrechnungszeitraum. Setall kauft ein Paket, wenn die Ausgaben das Guthaben von über der Schwelle auf die Schwelle oder darunter senken.
- Erinnerung zum Aufladen (Teams, die mit Pix zahlen): Statt automatisch abzubuchen, sendet Setall den Admins per E-Mail einen Pix-Code für das gewählte Paket.

## Verfügbarkeit und Voraussetzungen

- Nur Team-Admins können Guthaben aufladen oder diese Einstellungen ändern. Mitglieder können auf der Seite Abrechnung Bei einem Admin anfragen nutzen, was den Admins eine E-Mail sendet.
- Aufladen und automatisches Aufladen gehören zum Team-Tarif und setzen voraus, dass er aktiv und bezahlt ist. Im Tarif Kostenlos bietet die Seite Abrechnung stattdessen Auf Team wechseln an, und Setall pausiert, wenn das kostenlose Guthaben aufgebraucht ist.
- Die Schaltfläche Aufladen erscheint nur dort, wo die Installation einmaliges Aufladen anbietet.
- Pakete und ihre Preise zeigt die Seite Abrechnung, in US-Dollar oder, für Teams in Brasilien, in brasilianischen Real. Das Fenster Guthaben aufladen zeigt außerdem ungefähr, was 1.000 Credits beim Aufladen und als Teil eines Tarifs kosten.

## Verwendung

- Aufladen: Wählen Sie Aufladen auf der Karte Guthaben (sie erscheint auch im Banner für aufgebrauchtes Guthaben), wählen Sie ein Paket, prüfen Sie das Guthaben, das Sie danach haben, und zahlen Sie. Eine gespeicherte Karte wird sofort belastet, und das Guthaben wird hinzugefügt. Verlangt Ihre Bank eine zusätzliche Bestätigung oder zahlt das Team mit Pix, gelangen Sie auf eine Stripe-Zahlungsseite. Mit Pix zahlen Sie mit einem QR-Code oder einem Pix-Code in Ihrer Bank-App. Wiederholen Sie denselben Kauf im geöffneten Dialog, wird dessen Rechnung wiederverwendet. Ändert sich der Preis des Pakets, prüfen Sie den neuen Preis und bestätigen Sie erneut.
- Automatisches Aufladen: Schalten Sie es unter Automatisches Aufladen ein und legen Sie fest, bei welchem Schwellenwert ausgelöst wird, welches Paket gekauft wird und wie viel Sie pro Abrechnungszeitraum höchstens für automatisches Aufladen ausgeben. Die Seite zeigt, wie viel von diesem Limit der aktuelle Zeitraum verbraucht hat und wann es zurückgesetzt wird.
- Erinnerung zum Aufladen: Pix-Teams legen dieselbe Schwelle und dasselbe Paket fest. Admins erhalten den Pix-Code per E-Mail, und das Guthaben wird wenige Sekunden nach der Zahlung gutgeschrieben. Pix erlaubt eine automatische Abbuchung pro Monat, und der Tarif nutzt sie. Um aufzuladen, ohne dass jemand von Hand zahlt, fügen Sie für das automatische Aufladen eine Karte hinzu. Das Hinzufügen einer Karte pausiert die Pix-Erinnerung. Prüfen Sie das Limit für den Zeitraum auf der Seite Abrechnung und aktivieren Sie das automatische Aufladen per Karte, um Abbuchungen zu autorisieren.
- Rechnungen: Admins sehen eine Liste Rechnungen mit jedem Team-Tarif, jeder Tarifänderung, jedem Aufladen und automatischen Aufladen, dem dadurch hinzugefügten Guthaben und dem Status bezahlt, unbezahlt oder storniert. Bezahlen Sie eine unbezahlte Rechnung aus der Liste oder laden Sie jede Rechnung als PDF herunter.

## Grenzen

- Wenn eine Antwort das letzte Guthaben aufbraucht, können Sie nach dem Aufladen nachfragen. Setall behält die Antwort und wiederholt sie nicht.
- Eine Anfrage im Chat, die ohne Guthaben angehalten hat, geht in derselben Unterhaltung von selbst weiter, wenn das Guthaben innerhalb von 24 Stunden (in WhatsApp 22) über 0,50 US-Dollar steigt. Setall sagt vorher Bescheid, wiederholt keine fertigen Schritte und fragt weiter nach Freigaben. Zum Abbrechen senden Sie dort `!stop` oder eine neue Anfrage, oder löschen Sie Ihre Nachricht in Slack. Steht im Hinweis, dass Sie Setall zum Weitermachen auffordern sollen, tun Sie das nach dem Aufladen, zum Beispiel wenn ein Schritt noch lief oder Externe mitlesen können. Automatisierungen und Ziele gehen nie auf diese Weise weiter.
- Die Schwelle muss niedriger sein als das Guthaben im Paket. Das Speichern geänderter Einstellungen kauft außerdem ein Paket oder sendet eine Pix-Rechnung, wenn das Guthaben bereits bei der Schwelle oder darunter liegt. Weitere Ausgaben bei weiterhin niedrigem Guthaben wiederholen den Kauf oder die Erinnerung nicht.
- Das Limit für den Abrechnungszeitraum muss mindestens ein Paket abdecken. Admins mit Karte erhalten bei 80 % des Limits eine E-Mail. Würde das nächste Paket das Limit überschreiten, erhalten sie stattdessen einen Pausenhinweis. Automatische Käufe können im nächsten Zeitraum fortgesetzt werden oder wenn ein Admin das Limit erhöht.
- Setall sendet Admins eine E-Mail, wenn das Team 70 % und 90 % des Guthabens verbraucht hat, das nach dem letzten Aufladen oder der letzten Verlängerung verfügbar war, und wenn das Guthaben aufgebraucht ist. Neues Guthaben startet die Zählung neu. Überschreitet eine Abbuchung mehrere Stufen, wird bei der höchsten gewarnt. Ist ein verfügbares Paket für automatisches Aufladen oder Erinnerung eingerichtet, erhalten Admins die Nutzungswarnung nur, wenn das Guthaben aufgebraucht ist.
- Setall sendet diese Nutzungs- und Budgetwarnungen auch ohne E-Mail-Versand per Slack-Direktnachricht. Setall wählt bis zu fünf Admins mit bestätigter E-Mail-Adresse in der Reihenfolge ihres Teambeitritts aus. Ihre Adresse muss mit der eines aktiven Vollmitglieds im verbundenen Slack-Workspace übereinstimmen. Andere Mitglieder und Kanäle erhalten keine Warnung.
- E-Mail und Nachricht zum Verbrauch beginnen damit, was Setall seit dem letzten Aufladen erledigt hat: wie viele Anfragen von wie vielen Personen, wie viele geschriebene Dokumente und wie viele ausgeführte Automatisierungen. Gibt es noch wenig zu berichten, entfällt dieser Teil. Danach stehen das verbleibende Guthaben und wie lange es etwa reicht. Mitglieder und Automatisierungen werden nicht namentlich genannt.
- In der Nachricht öffnet „Verbrauch ansehen“ die vollständige Aufstellung, wofür das Guthaben verwendet wurde. Über die anderen Schaltflächen öffnen Sie die Abrechnung zum Aufladen oder zum Verwalten des automatischen Aufladens. Der Empfang kostet keine Credits.
- Erreicht die Nachricht bei 70 %, 90 % oder beim Pausieren des automatischen Aufladens am Limit nicht alle ausgewählten Admins, enthält die nächste Antwort an einen Admin im Web-Chat oder per Direktnachricht (WhatsApp, Telegram, iMessage oder Slack) einmalig das Guthaben und einen Link zur Abrechnung. Wer vorher auflädt, hebt die Warnung auf.
- Das größte Paket wird für das automatische Aufladen nicht angeboten. Kaufen Sie es mit Aufladen.
- Braucht eine Kartenabbuchung eine zusätzliche Bestätigung, wird das automatische Aufladen ausgeschaltet, und die Admins erhalten die Rechnung per E-Mail zur Zahlung.
- Aufladen ändert den Tarif nicht. Wird der Team-Tarif beendet, bleibt aufgeladenes Guthaben erhalten, aber neues Aufladen braucht einen aktiven Tarif.
- E-Mails an Admins setzen voraus, dass auf der Installation E-Mail eingerichtet ist und ein Admin eine bestätigte Adresse hat.

## Häufige Irrtümer

- „Aufgeladenes Guthaben verfällt wie das Tarif-Guthaben.“ Nein. Aufgeladenes Guthaben verfällt nie.
- „Das automatische Aufladen hat keine Obergrenze.“ Es gibt nie mehr aus als das Limit für den Abrechnungszeitraum, das ein Admin festgelegt hat.
- „Mitglieder können aufladen.“ Nur Admins können das. Mitglieder können auf der Seite Abrechnung einen Admin fragen.
- „Setall kann Guthaben aufladen, wenn ich im Chat darum bitte.“ Nein. Guthaben wird auf der Seite Abrechnung aufgeladen.
