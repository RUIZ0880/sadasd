# TMD Bot + API — instalación en tu VPS

Esta carpeta es **solo el bot** (Discord + API). Corre las 24 horas en tu VPS. La app de escritorio y la página web van aparte.

## 1. Prepara el VPS (Ubuntu 22.04 o 24.04)
Conéctate por SSH y pega esto:
```
sudo apt update && sudo apt install -y curl unzip build-essential python3
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
sudo npm install -g pm2
```
(`build-essential` y `python3` solo se usan si `npm install` tuviera que compilar algo; normalmente no.)

## 2. Sube la carpeta
Desde tu PC (cmd):
```
scp TMD-Bot.zip usuario@IP-DEL-VPS:~/
```
En el VPS:
```
unzip TMD-Bot.zip && cd TMD-Bot
```

## 3. Configura el `.env`
```
cp .env.example .env
nano .env
```
Rellena las variables (tabla abajo). Guarda con **Ctrl+O**, Enter, y sal con **Ctrl+X**.
Si ya tienes un `.env` que funciona en tu PC, **copia ese** (cambiando solo `PUBLIC_URL`).

## 4. Instala y enciende
```
npm install
pm2 start ecosystem.config.cjs
pm2 save
pm2 startup
```
`pm2 startup` te imprime un comando que empieza con `sudo env PATH=...`: **cópialo y ejecútalo** para que el bot arranque solo si el VPS se reinicia.

Comprueba que está vivo:
```
pm2 logs tmd-bot --lines 20
```
Debe decir `API lista en http://localhost:3000`. Para salir de los logs: Ctrl+C.

> Si `npm install` dice que un script de instalación fue bloqueado (npm muy nuevo), ejecuta:
> `npm install-scripts approve better-sqlite3` y luego `npm rebuild better-sqlite3`.

## 5. Dirección pública con HTTPS
El bot escucha en `localhost:3000`. Para que la app lo alcance desde cualquier PC necesita una dirección HTTPS: usa **Cloudflare Tunnel** (gratis). Los pasos están en el zip **TMD-Cloudflare** (`LEEME-CLOUDFLARE.md`, parte 2). Esa dirección (por ejemplo `https://api.tudominio.com`) va en `PUBLIC_URL`.

## 6. Discord Developer Portal (revisa todo)
- **Bot → Privileged Gateway Intents:** *Server Members Intent* y *Message Content Intent* encendidos.
- **OAuth2 → Redirects:** `https://api.tudominio.com/auth/callback`  (y guarda con *Save Changes*).
- **Permisos del bot en el servidor:** Ver canales, Leer historial, Enviar mensajes, Insertar enlaces, Ver registro de auditoría, Gestionar roles, Aislar miembros.
- En Discord, arrastra el **rol del bot por encima** de los roles que vendas en la tienda o quieras sancionar.
- Los regalos personalizados del Calendario Navideño se mandan por **mensaje directo**: el bot puede escribirle a cualquiera que comparta servidor con él, salvo a quien tenga bloqueados los mensajes directos de miembros del servidor (en ese caso el staff recibe el aviso y puede reenviarlo desde el panel).

## 7. Llevar tus datos actuales (XP, ranking, tienda…)
Con el bot **apagado** (`pm2 stop tmd-bot`), copia tu archivo `tmd.db` de la PC (carpeta `bot-api`) a esta carpeta del VPS, y enciende (`pm2 start tmd-bot`). Si no lo copias, empieza desde cero.

## 8. Mantenimiento
- Ver estado: `pm2 status` · ver errores: `pm2 logs tmd-bot`
- Reiniciar: `pm2 restart tmd-bot`
- Copia de seguridad (hazla seguido): `cp tmd.db respaldo-$(date +%F).db`
- Actualizar el bot: apágalo, reemplaza la carpeta `src`, y `pm2 restart tmd-bot`. Las tablas nuevas se crean solas y tus datos no se tocan.

## Variables del `.env`
| Variable | Qué poner |
|---|---|
| `DISCORD_TOKEN` | Token del bot (Developer Portal → Bot → Reset Token) |
| `DISCORD_CLIENT_SECRET` | Developer Portal → OAuth2 → Client Secret |
| `JWT_SECRET` | Una clave larga y aleatoria (el comando está en `.env.example`) |
| `PUBLIC_URL` | `https://api.tudominio.com` (la del Cloudflare Tunnel) |
| `PORT` | `3000` (no lo cambies, el túnel apunta ahí) |
| `GUILD_ID` | ID de tu servidor |
| `ALERT_CHANNEL_ID` | Canal privado del staff para alertas |
| `ADMIN_ROLE_IDS` | Rol(es) admin del panel, separados por coma |
| `VOICE_CHANNEL_IDS` | Canales de voz donde cuenta la XP, separados por coma |
| `ANNOUNCE_CHANNEL_ID` | Canal de anuncios públicos (opcional) |
| `CHRISTMAS_ROLE_ID` | Rol que puede abrir el Calendario Navideño |
| `TIMEZONE` | Tu zona horaria (decide cuándo empieza cada "día") |
| `DISCORD_CLIENT_ID` | Solo si tu aplicación no es la de TMD (opcional) |
| `DB_PATH` | Opcional: otra ruta para la base de datos |
