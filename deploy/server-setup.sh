#!/usr/bin/env bash
# nextlabel.uz uchun to'liq o'rnatish. ROOT sifatida ishga tushiriladi:
#   bash /home/SERVER_USER/asadbek/ar-album/deploy/server-setup.sh
# Ilova SERVER_USER nomidan pm2 orqali ishlaydi; root faqat nginx va SSL uchun kerak.
# Har bir bosqich tekshiriladi — xato bo'lsa to'xtaydi va serverdagi boshqa saytlarga tegmaydi.
set -euo pipefail

APP_USER="SERVER_USER"
DOMAIN="nextlabel.uz"
APP_PORT="3100"
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
NGINX_SITE="/etc/nginx/sites-available/${DOMAIN}"
NGINX_LINK="/etc/nginx/sites-enabled/${DOMAIN}"

step() { echo; echo "==> $*"; }
fail() { echo "XATO: $*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || fail "root sifatida ishga tushiring (su -)"

step "1/6 Tekshiruvlar"
# Domen boshqa konfiguratsiyada bo'lsa, bizniki u bilan to'qnashadi — o'zimiznikidan boshqasini qidiramiz
DOMAIN_RE="${DOMAIN//./\\.}"
if grep -rlE "server_name[^;]*[[:space:]]${DOMAIN_RE}[[:space:];]" /etc/nginx/sites-enabled/ 2>/dev/null | grep -v "/${DOMAIN}\$"; then
  fail "${DOMAIN} yuqoridagi nginx faylida allaqachon bor"
fi
# nginx hozir ham to'g'ri ishlayotganiga ishonch hosil qilamiz, aks holda reload boshqa saytlarni ham yiqitadi
nginx -t 2>/dev/null || fail "nginx konfiguratsiyasi bizdan oldin ham xato (nginx -t). Avval uni tuzatish kerak"
echo "OK: ${DOMAIN} bo'sh, nginx konfiguratsiyasi sog'lom, ilova papkasi: ${APP_DIR}"

step "2/6 .env sozlamalari"
ENV_FILE="${APP_DIR}/.env"
if [ ! -f "$ENV_FILE" ]; then
  ADMIN_PASSWORD="$(openssl rand -base64 24 | tr -d '/+=' | cut -c1-16)"
  cat > "$ENV_FILE" <<EOF
ADMIN_PASSWORD=${ADMIN_PASSWORD}
PORT=${APP_PORT}
HOST=127.0.0.1
PUBLIC_URL=https://${DOMAIN}
MAX_VIDEO_MB=200
EOF
  chmod 600 "$ENV_FILE"
  echo "Yangi .env yaratildi"
else
  echo "Mavjud .env saqlab qolindi"
fi

step "3/6 Ilovani o'rnatish (${APP_USER} nomidan, pm2)"
chown -R "${APP_USER}:${APP_USER}" "$APP_DIR"
su - "$APP_USER" -c "cd '${APP_DIR}' && bash deploy/install.sh"

step "4/6 nginx"
cp "${APP_DIR}/deploy/nginx-nextlabel.uz.conf" "$NGINX_SITE"
ln -sfn "$NGINX_SITE" "$NGINX_LINK"
if ! nginx -t; then
  # Bizning fayl xato bo'lsa, uni olib tashlaymiz — boshqa saytlar avvalgidek ishlashda davom etadi
  rm -f "$NGINX_LINK"
  fail "yangi nginx konfiguratsiyasi xato, o'zgarish bekor qilindi"
fi
systemctl reload nginx
echo "OK: http://${DOMAIN} nginx orqali ulandi"

step "5/6 SSL sertifikat (Let's Encrypt)"
certbot --nginx -d "$DOMAIN" --redirect

step "6/6 Yakuniy tekshiruv"
sleep 2
curl -sS -o /dev/null -w "https://${DOMAIN}/admin/ -> HTTP %{http_code}\n" "https://${DOMAIN}/admin/" || true
if ! systemctl is-enabled "pm2-${APP_USER}" >/dev/null 2>&1; then
  echo "Eslatma: server qayta yonganda pm2 ilovalarni o'zi ko'tarmasligi mumkin (pm2-${APP_USER} xizmati yo'q)."
fi

echo
echo "TAYYOR: https://${DOMAIN}/admin/"
if [ -n "${ADMIN_PASSWORD:-}" ]; then
  echo "Admin paroli: ${ADMIN_PASSWORD}   (yozib oling; ${ENV_FILE} ichida ham saqlangan)"
fi
