require('dotenv').config();

module.exports = {
    botName: process.env.BOT_NAME || 'Techbros MD',
    ownerName: process.env.OWNER_NAME || 'Techbros',
    prefix: process.env.PREFIX || '.',
    owners: (process.env.OWNERS || '23449126807818').split(',').map((n) => n.trim()),
    dbType: (process.env.DB_TYPE || 'sqlite').toLowerCase(),
    mongoUri: process.env.MONGO_URI || '',
    autoViewStatus: process.env.AUTO_VIEW_STATUS === 'true',
    autoLikeStatus: process.env.AUTO_LIKE_STATUS === 'true',
    statusLikeEmojis: (process.env.STATUS_LIKE_EMOJIS || '🔥,❤️,🚀,💯,⚡').split(','),
    antiDelete: process.env.ANTI_DELETE === 'true',
    antiCall: process.env.ANTI_CALL === 'true',
    autoReadMessages: process.env.AUTO_READ_MESSAGES === 'true',
    aiApiKey: process.env.AI_API_KEY || '',
    aiBaseUrl: process.env.AI_BASE_URL || 'https://api.groq.com/openai/v1',
    aiModel: process.env.AI_MODEL || 'llama-3.1-8b-instant',
    cooldownSeconds: parseInt(process.env.COOLDOWN_SECONDS || '2', 10),
    maxWarns: 3
};
