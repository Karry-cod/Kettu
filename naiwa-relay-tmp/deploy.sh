#!/usr/bin/env bash
# Run on Aliyun Guangzhou server as root. Expects relay.py in current dir.
# v2 (2026-12-22): cert-domain fallback (sslip.io -> nip.io, separate
# Let's Encrypt budgets), longer cert wait, Caddy install fallbacks,
# distinct exit codes so a HTTPS failure never looks like a relay failure.
# Exit codes: 0 ok | 1 relay local failure | 2 HTTPS not ready | 3 port conflict
set -uo pipefail

# --- 1. Relay service (local only, 127.0.0.1:8787) ---
mkdir -p /opt/naiwa-relay || exit 1
cp relay.py /opt/naiwa-relay/ || exit 1
if [ ! -f /opt/naiwa-relay/token ]; then
  python3 -c "import secrets; print(secrets.token_urlsafe(36))" > /opt/naiwa-relay/token || exit 1
  chmod 600 /opt/naiwa-relay/token
fi
cat > /etc/systemd/system/naiwa-relay.service <<'UNIT'
[Unit]
Description=Naiwa relay
After=network.target
[Service]
Environment=NAIWA_RELAY_PORT=8787
Environment=NAIWA_RELAY_LOG=/opt/naiwa-relay/events.jsonl
Environment=NAIWA_RELAY_COMMANDS=/opt/naiwa-relay/commands.json
ExecStart=/bin/sh -c 'NAIWA_RELAY_TOKEN=$(cat /opt/naiwa-relay/token) exec /usr/bin/python3 /opt/naiwa-relay/relay.py'
Restart=always
RestartSec=3
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now naiwa-relay || exit 1
sleep 1
if ! curl -sf --max-time 5 http://127.0.0.1:8787/health; then
  echo "RELAY_LOCAL_FAILED"
  journalctl -u naiwa-relay -n 20 --no-pager || true
  exit 1
fi
echo "RELAY_LOCAL_OK"

# --- 2. Public IP (override with PUBLIC_IP=... if detection fails) ---
IP="${PUBLIC_IP:-}"
if [ -z "$IP" ]; then
  IP=$(curl -s --connect-timeout 5 --max-time 10 https://api.ipify.org || true)
fi
if [ -z "$IP" ]; then
  IP=$(curl -s --connect-timeout 5 --max-time 10 https://ifconfig.me || true)
fi
if ! printf '%s' "$IP" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$'; then
  echo "PUBLIC_IP_DETECT_FAILED rerun with PUBLIC_IP=<server public ipv4>"
  exit 2
fi

# --- 3. Port conflict precheck (something else already on 443?) ---
if command -v ss >/dev/null && ! command -v caddy >/dev/null; then
  if ss -ltn 2>/dev/null | grep -Eq '[:.]443[[:space:]]'; then
    echo "PORT_443_OCCUPIED_BY_OTHER_SERVICE"
    ss -ltnp 2>/dev/null | grep -E '[:.](80|443)[[:space:]]' || true
    exit 3
  fi
fi

# --- 4. Caddy (GitHub release first, dnf fallback) ---
if ! command -v caddy >/dev/null; then
  if curl -fsSL --connect-timeout 10 --max-time 120 \
      https://github.com/caddyserver/caddy/releases/download/v2.10.2/caddy_2.10.2_linux_amd64.tar.gz \
      -o /tmp/caddy.tgz && tar -xzf /tmp/caddy.tgz -C /tmp caddy; then
    install -m755 /tmp/caddy /usr/local/bin/caddy
  else
    echo "CADDY_GITHUB_DOWNLOAD_FAILED trying dnf"
    dnf install -y caddy || true
  fi
fi
if ! command -v caddy >/dev/null; then
  echo "CADDY_INSTALL_FAILED relay is up locally, HTTPS pending"
  exit 2
fi

cat > /etc/systemd/system/caddy.service <<'UNIT'
[Unit]
Description=Caddy
After=network.target
[Service]
ExecStart=/usr/local/bin/caddy run --config /etc/caddy/Caddyfile
ExecReload=/usr/local/bin/caddy reload --config /etc/caddy/Caddyfile
Restart=always
RestartSec=3
[Install]
WantedBy=multi-user.target
UNIT
# If caddy came from dnf its path differs; point the unit at the real binary.
CADDY_BIN=$(command -v caddy)
sed -i "s|/usr/local/bin/caddy|${CADDY_BIN}|g" /etc/systemd/system/caddy.service
mkdir -p /etc/caddy
systemctl daemon-reload

# --- 5. HTTPS with cert-domain fallback ---
# sslip.io and nip.io share one Let's Encrypt budget each (50 certs/7d for
# the whole registered domain), so one being exhausted says nothing about
# the other. Try sslip.io first, then nip.io.
for SUFFIX in sslip.io nip.io; do
  DOMAIN="${IP}.${SUFFIX}"
  cat > /etc/caddy/Caddyfile <<CADDY
${DOMAIN} {
    reverse_proxy 127.0.0.1:8787
}
CADDY
  systemctl enable caddy >/dev/null 2>&1 || true
  systemctl restart caddy || true
  echo "TRYING_DOMAIN=${DOMAIN}"
  for _ in $(seq 1 12); do
    sleep 5
    if curl -sf --max-time 8 "https://${DOMAIN}/health"; then
      echo
      echo "DOMAIN=${DOMAIN}"
      echo "HTTPS_OK"
      exit 0
    fi
  done
  echo "DOMAIN_NOT_READY=${DOMAIN}"
  journalctl -u caddy -n 15 --no-pager || true
done

echo "HTTPS_NOT_READY relay is up locally; check: journalctl -u caddy -n 50"
exit 2
