#!/usr/bin/env bash
# Serverda (oddiy foydalanuvchi sifatida) ilovani o'rnatadi yoki yangilaydi.
# Ishlatish: bash deploy/install.sh   (loyiha papkasi ichidan)
set -euo pipefail

APP_NAME="ar-album"
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$APP_DIR"

if [ ! -f .env ]; then
  echo "XATO: .env topilmadi. Avval: cp .env.example .env && nano .env (ADMIN_PASSWORD, PORT, PUBLIC_URL)" >&2
  exit 1
fi

PORT="$(grep -E '^PORT=' .env | tail -1 | cut -d= -f2 | tr -d '[:space:]' || true)"
PORT="${PORT:-3000}"

# Port boshqa dastur tomonidan band bo'lsa to'xtaymiz — serverdagi boshqa loyihalarni buzmaslik uchun.
# grep -q ishlatilmaydi: pipefail bilan u awk'ga SIGPIPE berib, natijani teskari qilib yuborishi mumkin.
if ss -tlnH | awk '{print $4}' | grep -E "[:.]${PORT}\$" >/dev/null; then
  if ! pm2 describe "$APP_NAME" >/dev/null 2>&1; then
    echo "XATO: ${PORT}-port band. .env dagi PORT ni bo'sh portga o'zgartiring (nginx konfiguratsiyasida ham)." >&2
    exit 1
  fi
fi

npm ci --omit=dev --no-audit --no-fund
mkdir -p data uploads

pm2 startOrReload deploy/ecosystem.config.cjs --update-env
pm2 save

# Server javob berayotganini tekshiramiz
sleep 2
if curl -fsS -o /dev/null "http://127.0.0.1:${PORT}/admin/"; then
  echo "OK: ${APP_NAME} http://127.0.0.1:${PORT} da ishlayapti"
else
  echo "XATO: server javob bermadi. Log: pm2 logs ${APP_NAME} --lines 50" >&2
  exit 1
fi
