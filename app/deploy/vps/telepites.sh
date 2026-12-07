#!/bin/bash
# Fully Logistics WMS on one VPS (Ubuntu 22.04 or newer), two copies side by side:
#   app.fully.hu    the live one, follows the main branch, backed up every night
#   teszt.fully.hu  the test one, follows the development branch, may get sample data
# Caddy gives both HTTPS (Let's Encrypt); the DNS A records of both names point at this VPS.
#
# Run as root (or with sudo), any number of times: secrets (.env) and data already there are kept.
#   curl -fsSL https://raw.githubusercontent.com/MaczakG/fully-logistics/main/app/deploy/vps/telepites.sh | sudo bash
# Afterwards:
#   fully-wms-update app|teszt      install the newest version now (app: backup first)
#   fully-wms-backup                back up the live copy (also every night at 02:30)
#   fully-wms-teszt-mintaadat       fill the empty test copy with sample data, prints the logins
#   fully-wms-status                what runs, which version, health
set -euo pipefail

REPO_URL=${REPO_URL:-https://github.com/MaczakG/fully-logistics.git}
BASE=/opt/fully-wms
APP_DOMAIN=${APP_DOMAIN:-app.fully.hu}
TESZT_DOMAIN=${TESZT_DOMAIN:-teszt.fully.hu}
APP_BRANCH=${APP_BRANCH:-main}
TESZT_BRANCH=${TESZT_BRANCH:-claude/zen-einstein-rdf7rm}

[ "$(id -u)" = 0 ] || { echo "Rootként futtasd: ... | sudo bash"; exit 1; }
step() { echo; echo "=== $*"; }

step "A gép"
. /etc/os-release && echo "$PRETTY_NAME, $(nproc) mag"
free -h | sed -n 2p
df -h / | tail -1
MEM=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
if [ "$MEM" -lt 2000 ] && ! swapon --show | grep -q .; then
  # little memory: 2 GB swap so building the images does not run out
  echo "Kevés memória ($MEM MB): 2 GB swap fájl készül (/swapfile)."
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap -q /swapfile && swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

step "Csomagok és Docker"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q >/dev/null
apt-get install -y -q git curl ca-certificates openssl >/dev/null
if ! command -v docker >/dev/null; then curl -fsSL https://get.docker.com | sh >/dev/null; fi
systemctl enable --now docker >/dev/null
docker --version

step "A 80-as és 443-as port"
BUSY=$(ss -ltnpH '( sport = :80 or sport = :443 )' 2>/dev/null | grep -v docker-proxy || true)
if [ -n "$BUSY" ]; then
  echo "Más program használja a 80/443-as portot, a Caddy nem tud elindulni:"
  echo "$BUSY"
  echo "Állítsd le (pl. sudo systemctl disable --now apache2 vagy nginx), és futtasd újra."
  exit 1
fi
echo "Szabad."

step "A kód"
fetch() {  # dir branch
  if [ -d "$1/.git" ]; then
    git -C "$1" fetch -q origin "$2" && git -C "$1" reset -q --hard FETCH_HEAD
  else
    git clone -q --branch "$2" --single-branch "$REPO_URL" "$1"
  fi
  echo "$2" > "$BASE/$(basename "$1").branch"
  echo "$(basename "$1"): $2 $(git -C "$1" log -1 --format='%h %s')"
}
install -d "$BASE"
fetch "$BASE/app" "$APP_BRANCH"
fetch "$BASE/teszt" "$TESZT_BRANCH"

step "Titkok (.env) és adatmappák"
for NAME in app teszt; do
  ENV="$BASE/$NAME.env"
  if [ ! -f "$ENV" ]; then
    # generated here, never shown; ENCRYPTION_KEY is never generated again for existing data
    umask 077
    printf 'SETUP_TOKEN=%s\nENCRYPTION_KEY=%s\n' "$(openssl rand -hex 24)" "$(openssl rand -base64 32)" > "$ENV"
    umask 022
    echo "$ENV: új"
  else
    echo "$ENV: megvan, nem változik"
  fi
done
install -d /var/lib/fully-wms/files /var/lib/fully-wms-teszt/files /var/backups/fully-wms
chown -R 1000:1000 /var/lib/fully-wms /var/lib/fully-wms-teszt  # the container runs as node (1000)
chmod 700 /var/backups/fully-wms

step "Docker Compose és Caddy"
cat > "$BASE/compose.yaml" <<EOF
# Written by app/deploy/vps/telepites.sh: the live and the test copy and Caddy in front of them.
name: fully
services:
  app:
    build: { context: $BASE/app, dockerfile: app/deploy/docker/Dockerfile }
    image: fully-wms:app
    restart: unless-stopped
    env_file: $BASE/app.env
    volumes: ["/var/lib/fully-wms:/data"]
  teszt:
    build: { context: $BASE/teszt, dockerfile: app/deploy/docker/Dockerfile }
    image: fully-wms:teszt
    restart: unless-stopped
    env_file: $BASE/teszt.env
    volumes: ["/var/lib/fully-wms-teszt:/data"]
  caddy:
    image: caddy:2
    restart: unless-stopped
    ports: ["80:80", "443:443"]
    volumes: ["$BASE/Caddyfile:/etc/caddy/Caddyfile:ro", "caddy-data:/data", "caddy-config:/config"]
    depends_on: [app, teszt]
volumes:
  caddy-data: {}
  caddy-config: {}
EOF
cat > "$BASE/Caddyfile" <<EOF
(wms) {
	encode zstd gzip
	request_body {
		max_size 25MB
	}
	header {
		Strict-Transport-Security "max-age=31536000"
		-Server
	}
}
$APP_DOMAIN {
	import wms
	reverse_proxy app:8787
}
$TESZT_DOMAIN {
	import wms
	header X-Robots-Tag "noindex, nofollow"
	reverse_proxy teszt:8787
}
EOF
echo "$BASE/compose.yaml, $BASE/Caddyfile"

step "Parancsok és időzítők"
cat > /usr/local/sbin/fully-wms-backup <<'EOF'
#!/bin/bash
# The live copy's database (consistent copy) and uploaded files, kept for 30 days.
set -euo pipefail
DIR=/var/backups/fully-wms
STAMP=$(date +%F-%H%M)
install -d -m 700 "$DIR"
docker compose -f /opt/fully-wms/compose.yaml exec -T app node -e "new (require('node:sqlite').DatabaseSync)(process.env.DB_PATH).exec(\"VACUUM INTO '/data/backup-$STAMP.sqlite'\")"
mv "/var/lib/fully-wms/backup-$STAMP.sqlite" "$DIR/db-$STAMP.sqlite"
gzip "$DIR/db-$STAMP.sqlite"
install -d -o 1000 -g 1000 /var/lib/fully-wms/files  # empty until the first upload
tar -czf "$DIR/files-$STAMP.tar.gz" -C /var/lib/fully-wms files
find "$DIR" -type f -mtime +30 -delete
echo "Mentés kész: $DIR (db-$STAMP.sqlite.gz, files-$STAMP.tar.gz)"
EOF
cat > /usr/local/sbin/fully-wms-update <<'EOF'
#!/bin/bash
# Installs the newest version of a copy's branch: fully-wms-update app|teszt (app: backup first).
set -euo pipefail
NAME=${1:?Melyik: app vagy teszt}
DIR=/opt/fully-wms/$NAME
BRANCH=$(cat /opt/fully-wms/$NAME.branch)
if [ "$NAME" = app ] && docker compose -f /opt/fully-wms/compose.yaml ps --status running app | grep -q app; then /usr/local/sbin/fully-wms-backup; fi
git -C "$DIR" fetch -q origin "$BRANCH"
git -C "$DIR" reset -q --hard FETCH_HEAD
echo "$NAME: $(git -C "$DIR" log -1 --format='%h %s')"
docker compose -f /opt/fully-wms/compose.yaml up -d --build "$NAME"
for i in $(seq 1 30); do
  if docker compose -f /opt/fully-wms/compose.yaml exec -T "$NAME" node -e "fetch('http://127.0.0.1:8787/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))" 2>/dev/null; then
    echo "$NAME: fut, {\"ok\":true}"; exit 0
  fi
  sleep 2
done
echo "$NAME: nem válaszol. Napló: docker compose -f /opt/fully-wms/compose.yaml logs --tail 50 $NAME" >&2
exit 1
EOF
cat > /usr/local/sbin/fully-wms-autoupdate <<'EOF'
#!/bin/bash
# Every minute: a copy whose branch has a new commit is updated. A commit whose update failed is
# not tried again, only the next one.
set -uo pipefail
for NAME in app teszt; do
  DIR=/opt/fully-wms/$NAME
  BRANCH=$(cat /opt/fully-wms/$NAME.branch 2>/dev/null) || continue
  FAILED=/var/lib/fully-wms-autoupdate/$NAME.failed
  git -C "$DIR" fetch -q origin "$BRANCH" || continue
  NEW=$(git -C "$DIR" rev-parse FETCH_HEAD)
  [ "$(git -C "$DIR" rev-parse HEAD)" = "$NEW" ] && continue
  [ "$(cat "$FAILED" 2>/dev/null)" = "$NEW" ] && continue
  echo "$NAME: új verzió $(git -C "$DIR" log -1 --format='%h %s' "$NEW")"
  if /usr/local/sbin/fully-wms-update "$NAME"; then rm -f "$FAILED"
  else install -d -m 700 "$(dirname "$FAILED")"; echo "$NEW" > "$FAILED"; echo "$NAME: a frissítés nem sikerült ($NEW)" >&2; fi
done
EOF
cat > /usr/local/sbin/fully-wms-teszt-mintaadat <<'EOF'
#!/bin/bash
# Sample data on the empty test copy (clients, articles, stock, orders, users). Prints the logins
# and keeps them in /root/teszt-belepesek.txt (only root reads it). Only on an empty test copy.
set -euo pipefail
TOKEN=$(grep '^SETUP_TOKEN=' /opt/fully-wms/teszt.env | cut -d= -f2-)
umask 077
docker compose -f /opt/fully-wms/compose.yaml exec -T -e SETUP_TOKEN="$TOKEN" teszt node tools/sample-data.mjs http://127.0.0.1:8787 | tee /root/teszt-belepesek.txt
EOF
cat > /usr/local/sbin/fully-wms-status <<'EOF'
#!/bin/bash
# What runs, which version, the health of both copies.
docker compose -f /opt/fully-wms/compose.yaml ps
for NAME in app teszt; do
  echo "$NAME: $(cat /opt/fully-wms/$NAME.branch) $(git -C /opt/fully-wms/$NAME log -1 --format='%h %s')"
done
EOF
chmod 750 /usr/local/sbin/fully-wms-backup /usr/local/sbin/fully-wms-update /usr/local/sbin/fully-wms-autoupdate /usr/local/sbin/fully-wms-teszt-mintaadat /usr/local/sbin/fully-wms-status
cat > /etc/systemd/system/fully-wms-backup.service <<'EOF'
[Unit]
Description=Fully Logistics WMS backup (live copy)
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/fully-wms-backup
EOF
cat > /etc/systemd/system/fully-wms-backup.timer <<'EOF'
[Unit]
Description=Daily Fully Logistics WMS backup
[Timer]
OnCalendar=*-*-* 02:30
Persistent=true
[Install]
WantedBy=timers.target
EOF
cat > /etc/systemd/system/fully-wms-autoupdate.service <<'EOF'
[Unit]
Description=Fully Logistics WMS automatic update
Wants=network-online.target
After=network-online.target docker.service
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/fully-wms-autoupdate
EOF
cat > /etc/systemd/system/fully-wms-autoupdate.timer <<'EOF'
[Unit]
Description=Check for a new Fully Logistics WMS version every minute
[Timer]
OnActiveSec=1min
OnBootSec=2min
OnUnitActiveSec=1min
AccuracySec=5s
[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload

step "Indítás (az első build néhány perc)"
docker compose -f "$BASE/compose.yaml" up -d --build
for NAME in app teszt; do
  for i in $(seq 1 60); do
    if docker compose -f "$BASE/compose.yaml" exec -T "$NAME" node -e "fetch('http://127.0.0.1:8787/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))" 2>/dev/null; then
      echo "$NAME: fut"; break
    fi
    sleep 2
  done
done
systemctl enable --now fully-wms-backup.timer fully-wms-autoupdate.timer >/dev/null

step "Kívülről (a HTTPS-tanúsítvány az első percben készül)"
for D in "$APP_DOMAIN" "$TESZT_DOMAIN"; do
  for i in $(seq 1 30); do
    R=$(curl -fsS -m 10 "https://$D/api/health" 2>/dev/null || true)
    [ -n "$R" ] && break
    sleep 4
  done
  echo "https://$D/api/health: ${R:-még nem válaszol (DNS vagy tanúsítvány: docker compose -f $BASE/compose.yaml logs caddy)}"
done

cat <<EOF

=== Kész
Éles:  https://$APP_DOMAIN   ($APP_BRANCH ág)
Teszt: https://$TESZT_DOMAIN  ($TESZT_BRANCH ág)
Mindkettő magától frissül, amikor az ágára új kód kerül (percenként néz rá).

Az első adminisztrátor: nyisd meg a címet, és a rendszer a SETUP_TOKEN-t kéri. Kiolvasás:
  sudo grep SETUP_TOKEN $BASE/app.env      (éles)
  sudo grep SETUP_TOKEN $BASE/teszt.env    (teszt)
A teszt mintaadatokkal is feltölthető (üres teszt kell hozzá, a belépéseket kiírja):
  sudo fully-wms-teszt-mintaadat
Állapot: sudo fully-wms-status
EOF
