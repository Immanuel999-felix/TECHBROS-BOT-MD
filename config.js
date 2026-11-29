module.exports = {
    // Bot & Owner Identity
    botName: process.env.BOT_NAME || 'Techbros MD',
    ownerName: process.env.OWNER_NAME || 'Techbros',
    prefix: process.env.PREFIX || '.',
    owners: (process.env.OWNERS || '2349126807818').split(',').map((n) => n.trim()),

    // Login & Pairing Settings (Set usePairingCode to true for 8-digit code)
    usePairingCode: process.env.USE_PAIRING_CODE ? process.env.USE_PAIRING_CODE === 'true' : true,
    pairingNumber: process.env.PAIRING_NUMBER || '2349126807818',

    // Database Engine: 'sqlite' or 'mongo'
    dbType: (process.env.DB_TYPE || 'sqlite').toLowerCase(),
    mongoUri: process.env.MONGO_URI || '',

    // Automation & Protection Defaults
    autoViewStatus: process.env.AUTO_VIEW_STATUS ? process.env.AUTO_VIEW_STATUS === 'true' : true,
    autoLikeStatus: process.env.AUTO_LIKE_STATUS ? process.env.AUTO_LIKE_STATUS === 'true' : true,
    statusLikeEmojis: (process.env.STATUS_LIKE_EMOJIS || '🔥,❤️,🚀,💯,⚡').split(','),
    antiDelete: process.env.ANTI_DELETE ? process.env.ANTI_DELETE === 'true' : true,
    antiCall: process.env.ANTI_CALL ? process.env.ANTI_CALL === 'true' : false,
    autoReadMessages: process.env.AUTO_READ_MESSAGES ? process.env.AUTO_READ_MESSAGES === 'true' : false,

    // AI Chat Configuration (Groq / OpenAI / OpenRouter)
    aiApiKey: process.env.AI_API_KEY || '',
    aiBaseUrl: process.env.AI_BASE_URL || 'https://api.groq.com/openai/v1',
    aiModel: process.env.AI_MODEL || 'llama-3.1-8b-instant',

    // Rate Limiting & Moderation
    cooldownSeconds: parseInt(process.env.COOLDOWN_SECONDS || '2', 10),
    maxWarns: 3
};
