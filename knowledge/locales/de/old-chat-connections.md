---
id: old-chat-connections
title: Alte Chat-Verbindung entfernen
summary: Trennen Sie ein altes Konto für Slack, Slack Bot, Teams, Teams Bot, Telegram, WhatsApp oder iMessage und entfernen Sie danach den Zugriff im anderen Dienst, ohne Setall aus Ihren Chat-Apps zu löschen.
---

## Überblick

Früher ließen sich Konten für Slack, Teams, Telegram, WhatsApp und iMessage unter **Integrationen** verbinden. Heute verbinden Sie diese Dienste unter **Chat-Apps**. Ein altes Konto bleibt unter Integrationen sichtbar, damit Sie es trennen können. Eine erneute Anmeldung ist nicht möglich.

Nach dem Trennen nutzt Setall das Konto nicht mehr und die gespeicherte Anmeldung wird entfernt. Der andere Dienst zeigt die Berechtigung möglicherweise weiter an, oder der Schlüssel funktioniert noch an anderer Stelle. Unten steht, wo Sie das prüfen und entfernen.

## Verfügbarkeit und Voraussetzungen

- Eigene Konten können Sie selbst trennen. Admins können auch Teamkonten trennen.
- Im anderen Dienst brauchen Sie eventuell einen Admin oder die Person, die den Bot oder Schlüssel erstellt hat.
- Notieren Sie vorher den Kontonamen unter Integrationen und wer das Konto hinzugefügt hat. Klären Sie, wer dieselbe App, denselben Bot oder denselben Schlüssel noch nutzt.

## Verwendung

1. Öffnen Sie unter **Integrationen** das Konto und dann **Einstellungen**. Wählen Sie **Trennen**.
2. Suchen Sie den Dienst in der Tabelle und prüfen Sie, ob noch Zugriff besteht.

Bevor Sie im anderen Dienst etwas entfernen:

- **Können Sie zwei Apps nicht unterscheiden, entfernen Sie keine und fragen Sie einen Admin.** Setall in Ihren Team-Chats ist eine andere App als das alte Konto.
- **Nutzen mehrere Tools denselben Bot, Token oder dasselbe Geheimnis, prüfen Sie diese zuerst.** Nach dem Widerruf funktionieren sie alle nicht mehr. Hinterlegen Sie dort vorher einen neuen Schlüssel.

| Altes Konto | Anmeldung mit | Zugriff prüfen und entfernen |
| --- | --- | --- |
| Slack | Ihrem Slack-Konto | Öffnen Sie in der App-Verwaltung Ihres Workspace **Installed Apps**, die alte App und **Configuration**. Suchen Sie unter **Authorizations** die Person und wählen Sie **Revoke**. Wählen Sie nicht **Remove App**, denn das entfernt die App für alle. |
| Slack Bot | einer Bot-App im Workspace | Öffnen Sie dieselbe Seite und widerrufen Sie die Autorisierung des alten Kontos. Ein Slack-Admin sollte **Remove App** nur wählen, wenn niemand sonst die App nutzt. |
| Microsoft Teams | Ihrem Arbeitskonto | Öffnen Sie myapps.microsoft.com. Wählen Sie im Menü der App **Manage your application** und dann **Revoke permissions**. Hat ein Admin die Berechtigung erteilt, prüft ein Microsoft-365-Admin sie im Entra Admin Center unter **Enterprise apps**. |
| Microsoft Teams Bot | App-ID und Client-Geheimnis | Öffnen Sie im Entra Admin Center **App registrations**, die App Ihres Bots und **Certificates & secrets**. Löschen Sie das Geheimnis, das Sie Setall gegeben haben. |
| Telegram | einem Bot-Token | Der Besitzer des Bots öffnet in Telegram @BotFather, sendet /mybots, wählt den Bot und dann **API Token**. Dort lässt sich der aktuelle Token widerrufen. |
| WhatsApp | einem Zugriffstoken von Meta | Ein Admin öffnet in den Unternehmenseinstellungen von Meta **System users**, sucht den Nutzer des Tokens und widerruft den Token. |
| Chat API for WhatsApp | Token und Instanz-ID | Ersetzen Sie den Token oder schließen Sie die Instanz in Ihrem Konto bei diesem Anbieter. Öffnen Sie auf dem Telefon in WhatsApp **Verknüpfte Geräte** und melden Sie die nicht mehr benötigte Sitzung ab. |
| iMessage | einem Schlüssel eines anderen Anbieters | Ersetzen oder löschen Sie den Schlüssel in Ihrem Konto bei diesem Anbieter. |

Sehen Sie die App nicht oder fehlt Ihnen die Berechtigung? Senden Sie dem Admin den Kontonamen, die Person, die es hinzugefügt hat, und das Datum aus Integrationen. Bitten Sie darum, nur diese Autorisierung oder diesen Schlüssel zu entfernen.

## Grenzen

- **Behalten Sie die Setall-App, mit der Ihr Team chattet.** Sonst antwortet Setall in Slack oder Teams nicht mehr. Wird Setall aus Slack deinstalliert und nicht wieder verbunden, löscht Setall die bei sich gespeicherten Slack-Chats, Auslöser, das Kanalgedächtnis und reine Slack-Mitglieder. Die Nachrichten in Slack selbst bleiben erhalten. Mehr dazu unter [Slack](channel-slack.md).
- Setall kann den Zugriff im anderen Dienst nicht für Sie prüfen oder entfernen.
- Menünamen in anderen Diensten können sich ändern.

## Häufige Irrtümer

- „Das Trennen unter Integrationen entfernt Setall aus Slack oder Teams.“ Es entfernt nur das alte Konto. Setall unter **Chat-Apps** funktioniert weiter.
- „Ich kann das alte Konto später wieder hinzufügen.“ Das geht nicht. Verbinden Sie den Dienst stattdessen unter **Chat-Apps**. Das alte Konto wird dadurch nicht wiederhergestellt.
