#!/usr/bin/env bash
set -euo pipefail

# Автоматическая установка ГеоЖурнал на Ubuntu Server (без Docker)
# Запуск: sudo bash deploy/install-ubuntu.sh

APP_DIR="/opt/geojournal"
SERVICE_USER="geojournal"
SRC_DIR="$(cd "$(dirname "$0")/.." && pwd)"

if [[ $EUID -ne 0 ]]; then
  echo "Запустите скрипт с правами root: sudo bash deploy/install-ubuntu.sh"
  exit 1
fi

echo "==> Проверка Node.js (>= 22)..."
NEED_NODE=1
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR=$(node -v | sed -E 's/^v([0-9]+).*/\1/')
  if [[ "$NODE_MAJOR" -ge 22 ]]; then
    NEED_NODE=0
    echo "Найден Node.js $(node -v)"
  fi
fi

if [[ "$NEED_NODE" -eq 1 ]]; then
  echo "==> Устанавливаю Node.js 22 LTS..."
  apt-get update
  apt-get install -y ca-certificates curl gnupg
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

echo "==> Создание пользователя и копирование файлов в $APP_DIR..."
id -u "$SERVICE_USER" >/dev/null 2>&1 || useradd --system --create-home --shell /usr/sbin/nologin "$SERVICE_USER"
mkdir -p "$APP_DIR/data"

cp "$SRC_DIR/package.json" "$APP_DIR/"
cp "$SRC_DIR/index.html" "$SRC_DIR/styles.css" "$SRC_DIR/app.js" "$SRC_DIR/sw.js" "$SRC_DIR/manifest.json" "$SRC_DIR/icon.svg" "$APP_DIR/"
rm -rf "$APP_DIR/server"
cp -r "$SRC_DIR/server" "$APP_DIR/server"

if [[ ! -f "$APP_DIR/.env" ]]; then
  JWT_VAL=$(openssl rand -hex 32)
  cat > "$APP_DIR/.env" <<EOF
PORT=3000
HOST=0.0.0.0
DATA_DIR=$APP_DIR/data
JWT_SECRET=$JWT_VAL
ALLOW_PUBLIC_REGISTRATION=true
CORS_ORIGIN=*
EOF
  chmod 600 "$APP_DIR/.env"
fi

chown -R "$SERVICE_USER:$SERVICE_USER" "$APP_DIR"

echo "==> Настройка systemd-сервиса..."
cp "$SRC_DIR/deploy/geojournal.service" /etc/systemd/system/geojournal.service
systemctl daemon-reload
systemctl enable --now geojournal

echo ""
echo "✅ ГеоЖурнал установлен и запущен!"
echo "Проверка статуса: sudo systemctl status geojournal"
echo "Локальный адрес:  http://$(hostname -I | awk '{print $1}'):3000"
echo "Для HTTPS (рекомендуется для PWA) настройте Caddy (пример в deploy/Caddyfile.example) или Cloudflare Tunnel."
