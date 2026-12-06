// Configuración de pm2: mantiene el bot encendido, lo reinicia si falla y lo arranca con el VPS.
module.exports = { apps: [{ name: 'tmd-bot', script: 'src/index.js', cwd: __dirname, autorestart: true, max_memory_restart: '400M', env: { NODE_ENV: 'production' } }] };
