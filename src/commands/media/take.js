const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
const { addStickerExif } = require('../../utils/ffmpeg');

function getStickerMessage(m) {
    const quoted = m?.message?.extendedTextMessage?.contextInfo?.quotedMessage;
    const msg = quoted || m?.message;
    if (msg?.stickerMessage) return msg.stickerMessage;

    const findSticker = (obj, depth = 0) => {
        if (!obj || typeof obj !== 'object' || depth > 5) return null;
        if (obj.stickerMessage) return obj.stickerMessage;
        for (const key in obj) {
            const found = findSticker(obj[key], depth + 1);
            if (found) return found;
        }
        return null;
    };
    return findSticker(m);
}

module.exports = {
    name: 'take',
    aliases: ['steal', 'wm', 'rename'],
    category: 'media',
    desc: 'Change pack & author name on any sticker',
    async execute(ctx) {
        const sock = ctx.wa || ctx.client || ctx.sock || arguments[0];
        const m = ctx.raw || ctx.msg || arguments[1] || ctx;
        const args = Array.isArray(arguments[2]) ? arguments[2] : (ctx.args || []);
        const chatId = ctx.from || m?.chat || m?.key?.remoteJid;

        const reply = async (text) => {
            if (typeof ctx.reply === 'function') {
                try { return await ctx.reply(text); } catch (_) {}
            } else if (typeof m?.reply === 'function') {
                try { return await m.reply(text); } catch (_) {}
            } else if (sock && chatId) {
                try { return await sock.sendMessage(chatId, { text }); } catch (_) {}
            }
        };

        const stickerMsg = getStickerMessage(m) || getStickerMessage(ctx);
        if (!stickerMsg) {
            return reply('❌ Reply to any sticker with `.take PackName | AuthorName` (or just `.take`).');
        }

        const rawText = args.join(' ').trim();
        let pack = process.env.BOT_NAME || 'TECHBROS-MD ❄️';
        let author = m?.pushName || 'Realest_ice';

        if (rawText) {
            const parts = rawText.split('|').map(s => s.trim());
            if (parts[0]) pack = parts[0];
            if (parts[1]) author = parts[1];
        }

        try {
            const stream = await downloadContentFromMessage(stickerMsg, 'sticker');
            const chunks = [];
            for await (const chunk of stream) chunks.push(chunk);
            const buffer = Buffer.concat(chunks);

            const rebranded = await addStickerExif(buffer, pack, author);
            await sock.sendMessage(chatId, { sticker: rebranded });
        } catch (err) {
            console.error('[TAKE ERROR]:', err);
            await reply(`❌ Failed to rebrand sticker: ${err.message.split('\n')[0]}`);
        }
    }
};
