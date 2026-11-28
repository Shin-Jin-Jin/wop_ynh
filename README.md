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
