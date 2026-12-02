# nextlabel.uz serveriga joylash

Server: `SERVER_IP` (SSH port `SSH_PORT`, foydalanuvchi `SERVER_USER`). Domen: `nextlabel.uz` → `SERVER_IP` (A yozuv tayyor).
Serverda Node v24 va pm2 bor. `SERVER_USER` foydalanuvchisida `sudo` huquqi yo'q, shuning uchun **4-qadamni root huquqi bor odam bajaradi**.

## Tezkor yo'l (root paroli bilan)

Ilova `/home/SERVER_USER/asadbek/ar-album` papkasiga o'rnatiladi. Ikki buyruq kifoya:

```
:: Windows (cmd yoki PowerShell): arxivni serverga yuborish
scp -P SSH_PORT C:\Users\user\Desktop\ar-album.tgz SERVER_USER@SERVER_IP:~/
```

```bash
# Serverda, root sifatida (su -)
D=/home/SERVER_USER/asadbek/ar-album; mkdir -p $D && tar --no-same-owner -xzf /home/SERVER_USER/ar-album.tgz -C $D && bash $D/deploy/server-setup.sh
```

[server-setup.sh](server-setup.sh) quyidagilarni bajaradi:
1. Domen bandligini va nginx sog'lomligini tekshiradi.
2. `.env` ni tasodifiy admin paroli bilan yaratadi.
3. Ilovani `SERVER_USER` nomidan pm2 bilan ishga tushiradi.
4. nginx blokini qo'shadi. Xato chiqsa, o'zgarishni o'zi bekor qiladi.
5. certbot bilan SSL oladi.

Pastdagi qadamlar shu ishni qo'lda bajarish uchun.

## 1. Arxiv tayyorlash (Windows, PowerShell)

```powershell
cd C:\Users\user\Desktop\ZAFARBKQR
tar -czf ..\ar-album.tgz --exclude=node_modules --exclude=data --exclude=uploads --exclude=.env .
```

`data/`, `uploads/` va `.env` arxivga kirmaydi. Shuning uchun yangilashda serverdagi albomlar va parol saqlanib qoladi.

## 2. Serverga yuklash

```powershell
scp -P SSH_PORT ..\ar-album.tgz SERVER_USER@SERVER_IP:~/
```

## 3. Serverda o'rnatish

```bash
ssh -p SSH_PORT SERVER_USER@SERVER_IP
mkdir -p ~/ar-album && tar -xzf ~/ar-album.tgz -C ~/ar-album && cd ~/ar-album
cp -n .env.example .env && nano .env
```

`.env` ichida:

```
ADMIN_PASSWORD=<kuchli parol>
PORT=3100
HOST=127.0.0.1
PUBLIC_URL=https://nextlabel.uz
MAX_VIDEO_MB=1000
```

Videolar brauzerdan 8 MB lik bo'laklarda yuklanadi, shuning uchun 1000 MB lik video uchun ham nginx'dagi `client_max_body_size 250m` yetarli.

Keyin o'rnatish skriptini ishga tushiring:

```bash
bash deploy/install.sh
```

Skript port bo'shligini tekshiradi (band bo'lsa to'xtaydi), so'ng bog'liqliklarni o'rnatadi, pm2 orqali ishga tushiradi va javob berishini tekshiradi.

## 4. nginx va SSL (root huquqi kerak)

```bash
sudo cp ~/ar-album/deploy/nginx-nextlabel.uz.conf /etc/nginx/sites-available/nextlabel.uz
sudo ln -s /etc/nginx/sites-available/nextlabel.uz /etc/nginx/sites-enabled/nextlabel.uz
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d nextlabel.uz
```

- `nginx -t` xato bersa, reload qilmang: boshqa saytlar ishdan chiqmasligi kerak.
- `.env` dagi `PORT` 3100 emas bo'lsa, konfiguratsiyadagi `proxy_pass` ni ham o'zgartiring.
- Server reboot bo'lganda pm2 ilovalarni avtomatik ko'tarishi uchun (agar hali sozlanmagan bo'lsa): `sudo env PATH=$PATH:/usr/bin pm2 startup systemd -u SERVER_USER --hp /home/SERVER_USER`

Tayyor: <https://nextlabel.uz/admin/>

## Video siqish (FFmpeg)

`npm ci` vaqtida `ffmpeg-static` paketi ffmpeg binar faylini GitHub'dan yuklab oladi (`ffprobe` esa npm paketining o'zida keladi). Root huquqi kerak emas.

Ishga tushgandan keyin logda shu qator bo'lishi kerak:

```bash
pm2 logs ar-album --lines 20 | grep FFmpeg
# FFmpeg 6.1.1: video siqish yoqilgan
```

Agar `FFmpeg ishlamayapti` chiqsa (masalan, serverdan GitHub ochilmasa), sayt baribir ishlaydi — videolar siqilmasdan saqlanadi. Tuzatish uchun root huquqi bor odam tizimga ffmpeg o'rnatadi va `.env` ga yo'lini yozadi:

```bash
sudo apt install -y ffmpeg
# .env:
FFMPEG_PATH=/usr/bin/ffmpeg
FFPROBE_PATH=/usr/bin/ffprobe
```

So'ng `pm2 restart ar-album` — siqilmay qolgan videolar ishga tushishda avtomatik siqiladi.

## Kirish

Yangilangandan keyin bosh admin `https://nextlabel.uz/admin/` da **login: `admin`**, parol: `.env` dagi `ADMIN_PASSWORD` bilan kiradi. Fotograflar shu sahifadagi «Ro'yxatdan o'tish» orqali qo'shiladi. Narxlar va karta raqamini **Sozlamalar** bo'limida kiriting — shundan keyin fotograflar balansni to'ldira oladi.

## Yangilash

1–2-qadamlarni takrorlang, keyin serverda:

```bash
tar -xzf ~/ar-album.tgz -C ~/ar-album && cd ~/ar-album && bash deploy/install.sh
```
