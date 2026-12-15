# Deploy HPG on a VPS with CloudPanel

One Node.js site in CloudPanel. CloudPanel's Nginx terminates HTTPS and forwards to the app on
`127.0.0.1:3000`; PM2 keeps the app running.

```
internet --HTTPS--> Nginx (CloudPanel) --> Next.js 127.0.0.1:3000 --/api--> payment API 127.0.0.1:6100 --> SQLite
```

Next.js is the public entry point (checkout, `/admin`, `/HPG.js`, and the `/api` proxy). The payment
API is never exposed directly. The Android app, merchant servers and browsers all use the same
`https://pay.example.com` address.

Use your own domain wherever you see `pay.example.com`.

## 0. Before you start

- A VPS with CloudPanel installed, and a domain whose **A record** points at the VPS.
- Node.js **24** (the app needs `>=24.22.1`). Update CloudPanel if its Node list does not offer 24.
- Run **one** instance only. SQLite allows one writer and payment timers live in memory, so never scale
  this to several processes or servers.

## 1. Create the site

1. CloudPanel → **Sites → Add Site → Create a Node.js Site**.
2. Domain name `pay.example.com`, Node.js version **24**, **App Port `3000`**, then create it.
3. Open the site → **SSL/TLS → New Let's Encrypt Certificate** (needs the A record from step 0).

CloudPanel creates a site user (called `siteuser` below) and the folder `/home/siteuser/htdocs/pay.example.com`.

## 2. Get the code onto the server

SSH in as the **site user** (not root):

```bash
cd ~/htdocs/pay.example.com
rm -rf ./* ./.[!.]* 2>/dev/null            # remove CloudPanel's placeholder files
git clone https://github.com/Abhinavelaveni/paymentgateway.git .
mkdir -p ~/data                              # the database lives here, outside the code folder
```

(For a private repository use a deploy key or a token in the clone URL.)

## 3. Create the settings file

Create `.env` in the site folder. Generate each secret with
`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.

```ini
NODE_ENV=production
PORT=3000
PAYMENT_API_PORT=6100
PUBLIC_APP_URL=https://pay.example.com

USE_SQLITE_FALLBACK=true
SQLITE_DB_PATH=/home/siteuser/data/HPG_pg.sqlite

ENCRYPTION_MASTER_KEY=<64 hex characters>
JWT_SECRET=<64 hex characters>
ADMIN_API_TOKEN=<64 hex characters>

HPG_UNIQUE_PAISE=true
HPG_ALLOW_DEV_TOOLS=false
PAYMENT_GRACE_PERIOD_MS=0
# Storefront origins allowed to embed the checkout, space separated:
CHECKOUT_FRAME_ANCESTORS=https://shop.example.com
```

Rules for this file:
- Write values literally. `--env-file` does not expand `$VARIABLES` and does not need quotes.
- Never change `ENCRYPTION_MASTER_KEY` or `JWT_SECRET` after launch. Stored device keys and logins
  become unreadable.
- Keep it private: `chmod 600 .env`. `.env` is not committed to git.
- Every other setting is listed in `.env.example` and [CONFIGURATION.md](CONFIGURATION.md).

## 4. Build and start

```bash
npm ci --include=dev
npm run build
npm run build -w @HPG/web
npm install -g pm2          # skip if `pm2 -v` already works
pm2 start ecosystem.config.cjs
pm2 save
curl -fsS http://127.0.0.1:3000/health      # {"status":"UP",...}
```

Make PM2 start at boot. Run this **once as root**, using your site user's name:

```bash
pm2 startup systemd -u siteuser --hp /home/siteuser
```

Then run, as the site user, `pm2 save` again.

## 5. Nginx settings for live updates

The checkout page and the Android app use WebSockets (`/api/v1/checkout/:id/ws` and
`/api/v1/observers/ws`) and a server-sent event stream. Nginx must pass the upgrade headers and must
not buffer them.

CloudPanel → your site → **Vhost**. Check that the `location /` block that proxies to
`127.0.0.1:3000` has these lines, and add any that are missing:

```nginx
proxy_http_version 1.1;
proxy_set_header Host $host;
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header Upgrade $http_upgrade;
proxy_set_header Connection "upgrade";
```

and add this block **above** `location /`:

```nginx
# Live checkout updates and the phone app's connection: keep them open, never buffer.
location ~ ^/api/v1/(checkout/[^/]+/(ws|events|stream)|observers/ws)$ {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
}
```

Save, and CloudPanel reloads Nginx.

## 6. First login and phone

1. Open `https://pay.example.com/admin` and enter the `ADMIN_API_TOKEN` from `.env`.
2. Add your UPI ID and create the merchant account.
3. Install the Android app (use the download link in the admin dashboard), sign in, pair the phone, and allow notification access.
4. Place a ₹1 test order. The checkout should switch to paid within about a second of the phone
   seeing the bank alert.

## 7. Updating

As the site user:

```bash
cd ~/htdocs/pay.example.com
bash scripts/update-vps.sh
```

This pulls, installs, rebuilds and reloads PM2. Your `.env`, the database in `~/data` and the
`data/.secrets` folder are untouched.

## 8. Backups

- The database is `~/data/HPG_pg.sqlite` (plus `-wal` and `-shm` files while running).
- `data/.secrets` inside the site folder holds generated tokens if you did not set them in `.env`.
- Turn on CloudPanel **Backups** for the site, or copy both folders off the server regularly. Before
  copying the database by hand, run `sqlite3 ~/data/HPG_pg.sqlite ".backup '/home/siteuser/backup.sqlite'"`.

## 9. Troubleshooting

| Symptom | Check |
| :--- | :--- |
| 502 Bad Gateway | `pm2 logs hpg-pg --lines 100`. Confirm `PORT` in `.env` equals the App Port in CloudPanel. |
| App will not start | `pm2 logs`. A missing `.env`, or Node older than 24 (`node -v`), stops it. |
| Checkout does not update live | Section 5. Browser developer tools → Network → the `ws` request must show status 101. |
| Phone shows "cannot reach gateway" | Open `https://pay.example.com/health` in the phone's browser. Check the site's SSL certificate. |
| Links point to the wrong address | Set `PUBLIC_APP_URL` in `.env`, then `pm2 reload hpg-pg --update-env`. |
| Data gone after an update | `SQLITE_DB_PATH` must be the absolute path outside the code folder. |

Useful commands: `pm2 status`, `pm2 logs hpg-pg`, `pm2 reload hpg-pg --update-env`.

## Security checklist

- `HPG_ALLOW_DEV_TOOLS=false`.
- Nothing else is open to the internet except what CloudPanel serves (22, 80, 443, 8443). Port 3000 and
  6100 listen on loopback only.
- Restrict CloudPanel's own port (8443) to your IP in the firewall.
- `CHECKOUT_FRAME_ANCESTORS` lists only your storefront origins.
- A VPS disk is not backed up for you. Do section 8.
