const fs = require('fs');
const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
const sharp = require('sharp');
const axios = require('axios');
const FormData = require('form-data');
const { getFfmpegPath, runFfmpeg, tempFile, safeUnlink } = require('../../utils/ffmpeg');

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

async function localWebpToMp4(webpBuffer) {
    const gifPath = tempFile('gif');
    const mp4Path = tempFile('mp4');
    try {
        const gifBuffer = await sharp(webpBuffer, { animated: true }).gif().toBuffer();
        fs.writeFileSync(gifPath, gifBuffer);

        await runFfmpeg([
            '-y', '-i', gifPath,
            '-movflags', 'faststart',
            '-pix_fmt', 'yuv420p',
            '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
            '-c:v', 'libx264',
            '-preset', 'ultrafast',
            mp4Path
        ]);
        return fs.readFileSync(mp4Path);
    } finally {
        safeUnlink(gifPath, mp4Path);
    }
}

async function ezgifConvert(buffer) {
    const headers = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
        'Origin': 'https://ezgif.com',
        'Referer': 'https://ezgif.com/webp-to-mp4'
    };

    const form1 = new FormData();
    form1.append('new-image', buffer, 'sticker.webp');

    const res1 = await axios.post('https://s6.ezgif.com/webp-to-mp4', form1, {
        headers: { ...form1.getHeaders(), ...headers }
    });

    const fileMatch = res1.data.match(/name="file" value="([^"]+)"/);
    const tokenMatch = res1.data.match(/name="token" value="([^"]+)"/);
    if (!fileMatch || !tokenMatch) throw new Error('Cloudflare_Block');

    const form2 = new FormData();
    form2.append('file', fileMatch[1]);
    form2.append('token', tokenMatch[1]);
    form2.append('convert', 'Convert WebP to MP4!');

    const res2 = await axios.post(`https://s6.ezgif.com/webp-to-mp4/${fileMatch[1]}`, form2, {
        headers: { ...form2.getHeaders(), ...headers }
    });

    const vidMatch = res2.data.match(/<source src="([^"]+)"/);
    if (!vidMatch) throw new Error('Video_Not_Generated');

    const vidUrl = vidMatch[1].startsWith('http') ? vidMatch[1] : `https:${vidMatch[1]}`;
    const vidRes = await axios.get(vidUrl, { responseType: 'arraybuffer', headers });
    return Buffer.from(vidRes.data);
}

module.exports = {
    name: 'extract',
    aliases: ['toimg', 'tovideo', 'tomp4', 'unstick', 'extreact'],
    category: 'media',
    desc: 'Extract sticker to clean Image or MP4 Video',
    async execute(ctx) {
        const sock = ctx.wa || ctx.client || ctx.sock || arguments[0];
        const m = ctx.raw || ctx.msg || arguments[1] || ctx;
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
            return reply('❌ Reply to a sticker with `.extract`');
        }

        const isAnimated = Boolean(stickerMsg.isAnimated);
        await reply(`🔄 Extracting ${isAnimated ? 'Video' : 'Image'}...`);

        try {
            const stream = await downloadContentFromMessage(stickerMsg, 'sticker');
            const chunks = [];
            for await (const chunk of stream) chunks.push(chunk);
            const buffer = Buffer.concat(chunks);

            if (isAnimated) {
                const mp4Buffer = getFfmpegPath()
                    ? await localWebpToMp4(buffer)
                    : await ezgifConvert(buffer);
                await sock.sendMessage(chatId, { video: mp4Buffer, caption: '🎬 Techbros MD ❄️' });
            } else {
                // Trim empty transparent borders so extracted image has clean proportions
                const cleanImg = await sharp(buffer)
                    .trim({ threshold: 10 })
                    .png()
                    .toBuffer()
                    .catch(() => sharp(buffer).png().toBuffer());

                await sock.sendMessage(chatId, { image: cleanImg, caption: '🖼️ Techbros MD ❄️' });
            }
        } catch (err) {
            console.error('[EXTRACT ERROR]:', err);
            await reply(`❌ Failed to extract media: ${err.message.split('\n')[0]}`);
        }
    }
};
