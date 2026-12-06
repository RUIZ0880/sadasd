const bot = require('./bot');
const { listen } = require('./server');

Promise.resolve(bot.start()).catch(e => { console.error(e.message); process.exit(1); });
listen();
