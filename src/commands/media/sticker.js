const fs = require('fs');
const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
const sharp = require('sharp');
const { getFfmpegPath, runFfmpeg, tempFile, safeUnlink, addStickerExif } = require('../../utils/ffmpeg');

const MAX_STICKER_BYTES = 495 * 1024;

function findMediaPayload(obj, depth = 0) {
    if (!obj || typeof obj !== 'object' || depth > 10) return null;
    if (obj.imageMessage) return { type: 'image', message: obj.imageMessage };
    if (obj.videoMessage) return { type: 'video', message: obj.videoMessage };
    for (const key in obj) {
        const found = findMediaPayload(obj[key], depth + 1);
        if (found) return found;
    }
    return null;
}

async function videoToSticker(videoBuffer, keepFull = false) {
    const inPath = tempFile('mp4');
    const outPath = tempFile('webp');
    try {
        fs.writeFileSync(inPath, videoBuffer);

        const passes = [
            { dur: '7', fps: 15, q: '50', size: 512 },
            { dur: '5', fps: 10, q: '30', size: 512 },
            { dur: '4', fps: 8,  q: '22', size: 384 }
        ];

        let outBuf = null;
        for (const p of passes) {
            const vf = keepFull
                ? `scale=${p.size}:${p.size}:force_original_aspect_ratio=decrease,fps=${p.fps},pad=${p.size}:${p.size}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`
                : `scale=${p.size}:${p.size}:force_original_aspect_ratio=increase,crop=${p.size}:${p.size},fps=${p.fps}`;

            await runFfmpeg([
                '-y', '-i', inPath, '-t', p.dur,
                '-vf', vf,
                '-vcodec', 'libwebp', '-lossless', '0', '-compression_level', '6',
                '-q:v', p.q, '-loop', '0', '-preset', 'default', '-an', '-vsync', '0',
                outPath
            ]);

            outBuf = fs.readFileSync(outPath);
            if (outBuf.length <= MAX_STICKER_BYTES) break;
        }

        return outBuf;
    } finally {
        safeUnlink(inPath, outPath);
    }
}

module.exports = {
    name: 'sticker',
    aliases: ['s', 'stiker'],
    category: 'media',
    desc: 'Convert Image or Video to Sticker with Pack/Author Name',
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

        const media = findMediaPayload(m) || findMediaPayload(ctx);
        if (!media) {
            return reply('❌ Send or reply to an *image* or *short video* with `.sticker` (or `.sticker Pack | Author`).');
        }

        if (media.type === 'video' && !getFfmpegPath()) {
            return reply('❌ Video-to-Sticker requires FFmpeg, which is missing on this host. Send an image instead.');
        }

        const rawText = args.join(' ').trim();
        const keepFull = /^full$/i.test(rawText);
        let pack = process.env.BOT_NAME || 'TECHBROS-MD ❄️';
        let author = 'Realest_ice';

        if (rawText && !keepFull) {
            const parts = rawText.split('|').map(s => s.trim());
            if (parts[0]) pack = parts[0];
            if (parts[1]) author = parts[1];
        }

        await reply(`⏳ Converting ${media.type === 'video' ? 'video' : 'image'} to sticker...`);

        try {
            const stream = await downloadContentFromMessage(media.message, media.type);
            const chunks = [];
            for await (const chunk of stream) chunks.push(chunk);
            const buffer = Buffer.concat(chunks);

            let webpBuffer;
            if (media.type === 'video') {
                webpBuffer = await videoToSticker(buffer, keepFull);
            } else {
                webpBuffer = await sharp(buffer)
                    .resize(512, 512, {
                        fit: keepFull ? 'contain' : 'cover',
                        position: 'centre',
                        background: { r: 0, g: 0, b: 0, alpha: 0 }
                    })
                    .webp({ quality: 85 })
                    .toBuffer();
            }

            const finalSticker = await addStickerExif(webpBuffer, pack, author);
            await sock.sendMessage(chatId, { sticker: finalSticker });
        } catch (error) {
            console.error('[STICKER ERROR]:', error);
            await reply(`❌ Conversion failed: ${error.message.split('\n')[0]}`);
        }
    }
};
