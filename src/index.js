require('dotenv').config();
const settings = require('./config/settings');
const db = require('./database');
const { loadCommands } = require('./core/loader');
const { connectToWhatsApp } = require('./core/socket');

async function bootstrap() {
    console.log('==============================================');
    console.log(`   🚀 ${settings.botName.toUpperCase()} INITIALIZING...`);
    console.log('==============================================');

    await db.init();
    loadCommands();
    await connectToWhatsApp();
}

process.on('uncaughtException', (err) => {
    console.error('🔥 [UNCAUGHT EXCEPTION]:', err);
});

process.on('unhandledRejection', (err) => {
    console.error('🔥 [UNHANDLED REJECTION]:', err);
});

bootstrap();
