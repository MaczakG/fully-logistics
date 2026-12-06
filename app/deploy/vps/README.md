# Fully WMS a VPS-en: app.fully.hu és teszt.fully.hu

Egy Ubuntu VPS-en két példány fut egymás mellett, saját adatbázissal:

| Cím | Mi ez | Melyik ágat követi | Adatok | Mentés |
| --- | --- | --- | --- | --- |
| https://app.fully.hu | éles | `main` | `/var/lib/fully-wms` | naponta 02:30, `/var/backups/fully-wms`, 30 napig |
| https://teszt.fully.hu | teszt, fejlesztéshez | a fejlesztési ág (`/opt/fully-wms/teszt.branch`) | `/var/lib/fully-wms-teszt` | nincs |

A HTTPS-t a Caddy adja (Let's Encrypt). A két név DNS-ben „DNS only” A rekorddal a VPS IP-jére mutat (Cloudflare, fully.hu zóna). A VPS-en a 80-as és a 443-as portnak nyitva kell lennie.

## Telepítés

A VPS-en, rootként vagy sudo-val (többször is futtatható, a titkokat és az adatokat nem írja felül):

```bash
curl -fsSL https://raw.githubusercontent.com/MaczakG/fully-logistics/main/app/deploy/vps/telepites.sh | sudo bash
```

A szkript (`telepites.sh`): Docker, a kód két példányban (`/opt/fully-wms/app`, `/opt/fully-wms/teszt`), a titkok (`/opt/fully-wms/app.env`, `teszt.env`: `SETUP_TOKEN`, `ENCRYPTION_KEY`, csak a szerveren), Docker Compose (`/opt/fully-wms/compose.yaml`) és Caddy (`/opt/fully-wms/Caddyfile`), a napi mentés és a percenkénti automatikus frissítés (systemd időzítők). Kevés memóriánál 2 GB swapot is készít.

Az `ENCRYPTION_KEY`-t soha ne generáld újra: ezzel vannak titkosítva a mentett jelszavak és kulcsok (futár, webshop, Billingo).

## Első belépés

Nyisd meg a címet: a rendszer a `SETUP_TOKEN`-t kéri, és létrehozza az első adminisztrátort.

```bash
sudo grep SETUP_TOKEN /opt/fully-wms/app.env     # éles
sudo grep SETUP_TOKEN /opt/fully-wms/teszt.env   # teszt
```

A teszt mintaadatokkal is feltölthető (csak üresen; a belépéseket kiírja, és a `/root/teszt-belepesek.txt` fájlba menti):

```bash
sudo fully-wms-teszt-mintaadat
```

## Napi használat

| Parancs | Mit csinál |
| --- | --- |
| `sudo fully-wms-status` | mi fut, melyik verzió |
| `sudo fully-wms-update app` | az éles példány frissítése most (előtte mentés) |
| `sudo fully-wms-update teszt` | a teszt példány frissítése most |
| `sudo fully-wms-backup` | az éles példány mentése most |
| `sudo docker compose -f /opt/fully-wms/compose.yaml logs --tail 50 app` | az éles példány naplója (`teszt`, `caddy` ugyanígy) |

Az automatikus frissítés percenként megnézi mindkét ágat; ha új commit van, telepíti. Egy sikertelen verziót nem próbál újra, csak a következőt. Kikapcsolás: `sudo systemctl disable --now fully-wms-autoupdate.timer`.

A teszt másik ágat követhet: írd az ág nevét a `/opt/fully-wms/teszt.branch` fájlba, majd `sudo fully-wms-update teszt`.

## Visszaállítás mentésből (éles)

```bash
cd /opt/fully-wms
sudo docker compose stop app
sudo gunzip -c /var/backups/fully-wms/db-ÉÉÉÉ-HH-NN-ÓÓPP.sqlite.gz | sudo tee /var/lib/fully-wms/wms.sqlite >/dev/null
sudo tar -xzf /var/backups/fully-wms/files-ÉÉÉÉ-HH-NN-ÓÓPP.tar.gz -C /var/lib/fully-wms
sudo chown -R 1000:1000 /var/lib/fully-wms
sudo docker compose up -d app
```
