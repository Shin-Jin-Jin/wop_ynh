# Wahrheit oder Pflicht 18+ für YunoHost

Ein privates YunoHost-Paket für den Multiplayer-Prototyp. Die App-Dateien sind im Paket enthalten (`sources/app`), es wird also nichts aus dem Internet geladen außer Node.js.

Voraussetzung ist YunoHost 12 oder neuer.

## 1. Eigene Subdomain anlegen

Die App läuft direkt im Hauptpfad einer Domain, z. B. `wop.deinedomain.de`.

```bash
# DNS-Eintrag (A/AAAA oder CNAME) auf deinen YunoHost-Server setzen, dann:
yunohost domain add wop.deinedomain.de
yunohost domain cert install wop.deinedomain.de
```

## 2. Installieren

```bash
yunohost app install https://github.com/Shin-Jin-Jin/wop_ynh --force \
  --args "domain=wop.deinedomain.de&init_main_permission=visitors"
```

`--force` überspringt die Rückfrage, weil das Paket nicht aus dem offiziellen Katalog kommt. `visitors` sorgt dafür, dass deine Freunde ohne YunoHost-Konto beitreten können.

Danach ist das Spiel unter `https://wop.deinedomain.de` erreichbar und lässt sich auf dem Handy als App installieren.

## Aktualisieren, Logs, Entfernen

```bash
yunohost app upgrade wop --url https://github.com/Shin-Jin-Jin/wop_ynh   # neueste Version von GitHub
yunohost service log wop                                                 # Log ansehen
yunohost app remove wop                                                  # entfernen
```

Bei jeder neuen Version die `version` in `manifest.toml` hochzählen (z. B. `0.1.0~ynh2`), sonst meldet YunoHost „schon aktuell“. Notfalls hilft `--force` beim Upgrade.

Backups laufen wie bei jeder YunoHost-App mit (`yunohost backup create --apps wop`). Spielstände werden nicht gespeichert, Räume leben nur im Arbeitsspeicher.

## Eigene Level, Karten und Finale

In der Lobby kann der Master unter „Eigene Level, Karten & Finale“ eine JSON-Datei hochladen oder eine Liste einfügen. Möglich sind bis zu 20 eigene Level, zusammen mit den 5 Standard-Leveln also 25. Mit „Als JSON sichern“ lädst du dir den übernommenen Stand wieder herunter. „Vorlage mit allen Karten“ enthält zusätzlich alle Standardkarten zum Bearbeiten. Doppelte Standardkarten werden beim Hochladen ignoriert.

Ein Beispiel liegt in [`beispiel-karten.json`](beispiel-karten.json):

```json
{
  "format": "wop-karten",
  "version": 1,
  "levels": [ { "nr": 6, "name": "Intensiv", "farbe": "#7b2cbf" } ],
  "karten": [
    { "level": 6, "typ": "W", "text": "Eine Frage" },
    { "level": 6, "typ": "P", "text": "Eine Aufgabe mit {p}" }
  ],
  "finale": [ { "level": 6, "text": "Finale für alle" } ]
}
```

- `typ`: `W` für Wahrheit, `P` für Pflicht
- `{p}` wird durch eine zweite Person ersetzt, die vorher gefragt wird
- `farbe` ist optional, sonst wird eine Farbe vergeben
- Als Zeilenliste geht dasselbe so: `L|6|Name`, `6|P|Text`, `3|W|Text`, `F|6|Finale-Text`, `L|16|Name|finale`

### Finale

Das Finale ist eine Aufgabe für alle zusammen und beendet das Spiel. Der Master startet es per Hand oder stellt ein, dass es nach 3, 5, 8, 10 oder 15 Runden automatisch kommt. Gezogen wird eine Finale-Karte aus dem höchsten Level, das die Runde gemeinsam erreicht hat. Senkt jemand im Finale seine Grenze, wird die Karte passend ausgetauscht. Wer nicht mitmachen will, setzt aus.

### Finale-Level

Ein eigenes Level kann als Finale-Level markiert werden, in JSON mit `"finale": true`, als Zeile mit `L|16|Name|finale`. Es steht immer ganz am Ende und erscheint in der Levelleiste als **F**. Alle Karten darauf sind Finale-Karten für die ganze Gruppe.

- Erreichbar ist es nur direkt nach dem letzten normalen Level, also z. B. Level 16 nach Level 15.
- Stehen alle dort und es kommt das Finale (per Knopf, nach X Runden oder durch Antippen von **F**), stimmen alle anonym ab.
- Sagen alle Ja, kommt eine Karte aus dem Finale-Level. Sagt jemand Nein, gibt es stattdessen das normale Finale aus dem erreichten Level.
- Senkt jemand im Finale-Level seine Grenze, wird ebenfalls auf das normale Finale gewechselt.

## Wenn etwas schiefgeht

```bash
yunohost log list
yunohost log share <name-des-logs>
```

Den Link aus `log share` kannst du mir schicken, dann sehe ich, an welcher Stelle es hakt.

## Aufbau

- `manifest.toml` – App-Daten, Installationsfragen (Domain, Zugriff), Port 8095 (wird bei Belegung automatisch verschoben)
- `conf/nginx.conf` – Reverse Proxy ohne Puffer, damit die Live-Updates durchkommen
- `conf/systemd.service` – Dienst als eigener Benutzer, abgeschottet
- `scripts/` – install, upgrade, remove, backup, restore
- `sources/app/` – die App selbst (Icons liegen als Base64-Text daneben, der Server liefert sie als PNG aus)
