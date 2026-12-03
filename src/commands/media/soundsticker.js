const fs = require('fs');
const axios = require('axios');
const sharp = require('sharp');
const {
    prepareWAMessageMedia,
    downloadContentFromMessage,
    proto
} = require('@whiskeysockets/baileys');
const { getFfmpegPath, runFfmpeg, tempFile, safeUnlink, addStickerExif } = require('../../utils/ffmpeg');

const MAX_STICKER_BYTES = 495 * 1024;

function findMediaPayload(obj, depth = 0) {
    if (!obj || typeof obj !== 'object' || depth > 10) return null;
    if (obj.videoMessage) return { mediaType: 'videoMessage', dlType: 'video', message: obj.videoMessage };
    if (obj.imageMessage) return { mediaType: 'imageMessage', dlType: 'image', message: obj.imageMessage };
    if (obj.stickerMessage) return { mediaType: 'stickerMessage', dlType: 'sticker', message: obj.stickerMessage };
    if (obj.audioMessage) return { mediaType: 'audioMessage', dlType: 'audio', message: obj.audioMessage };

    for (const key of Object.keys(obj)) {
        if (key === 'sock' || key === 'client' || key === 'wa' || key === 'ev') continue;
        const found = findMediaPayload(obj[key], depth + 1);
        if (found) return found;
    }
    return null;
}

async function downloadPayloadBuffer(payload) {
    const stream = await downloadContentFromMessage(payload.message, payload.dlType);
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    return Buffer.concat(chunks);
}

function encodeVarint(value) {
    const bytes = [];
    let v = value >>> 0;
    while (v > 0x7f) {
        bytes.push((v & 0x7f) | 0x80);
        v >>>= 7;
    }
    bytes.push(v);
    return Buffer.from(bytes);
}

function encodeFieldVarint(fieldNum, value) {
    return Buffer.concat([encodeVarint((fieldNum << 3) | 0), encodeVarint(value)]);
}

function encodeFieldBytes(fieldNum, buf) {
    return Buffer.concat([encodeVarint((fieldNum << 3) | 2), encodeVarint(buf.length), buf]);
}

const pendingSoundStickers = new Map();
let hookInstalled = false;

function installEncodeHook() {
    if (hookInstalled) return;
    hookInstalled = true;

    const originalEncode = proto.Message.encode.bind(proto.Message);
    proto.Message.encode = function (message, writer) {
        const directPath = message?.stickerMessage?.directPath;
        if (directPath && pendingSoundStickers.has(directPath)) {
            const rawBytes = pendingSoundStickers.get(directPath);
            if (writer) {
                writer._push((val, buf, pos) => {
                    buf.set(val, pos);
                }, rawBytes.length, rawBytes);
                return writer;
            }
            return { finish: () => rawBytes };
        }
        return originalEncode(message, writer);
    };
}

function buildSoundStickerPayload(stickerMessage, audioMessage, emoji = '🎵') {
    const stickerBytes = Buffer.from(proto.Message.StickerMessage.encode(stickerMessage).finish());
    const audioBytes = Buffer.from(proto.Message.AudioMessage.encode(audioMessage).finish());

    const extendedSticker = Buffer.concat([
        stickerBytes,
        encodeFieldVarint(24, 0),
        encodeFieldBytes(25, Buffer.from(emoji, 'utf8')),
        encodeFieldBytes(26, audioBytes)
    ]);

    const innerMessage = encodeFieldBytes(26, extendedSticker);
    const wrappedField1 = encodeFieldBytes(1, innerMessage);
    return encodeFieldBytes(134, wrappedField1);
}

async function imageToWebp(inputBuffer) {
    return sharp(inputBuffer)
        .resize(512, 512, {
            fit: 'cover',
            position: 'centre'
        })
        .webp({ quality: 85 })
        .toBuffer();
}

async function videoToAnimatedWebp(inputBuffer) {
    const inPath = tempFile('mp4');
    const outPath = tempFile('webp');
    try {
        fs.writeFileSync(inPath, inputBuffer);

        const passes = [
            { dur: '6', fps: 15, q: '50', size: 512 },
            { dur: '5', fps: 10, q: '30', size: 512 },
            { dur: '4', fps: 8,  q: '22', size: 384 }
        ];

        let outBuf = null;
        for (const p of passes) {
            const vf = `scale=${p.size}:${p.size}:force_original_aspect_ratio=increase,crop=${p.size}:${p.size},fps=${p.fps}`;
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

async function toOggOpus(inputBuffer, ext = 'bin') {
    if (inputBuffer.length > 4 && inputBuffer.slice(0, 4).toString('ascii') === 'OggS') {
        return inputBuffer;
    }

    const inPath = tempFile(ext);
    const outPath = tempFile('ogg');
    try {
        fs.writeFileSync(inPath, inputBuffer);
        await runFfmpeg([
            '-y', '-i', inPath, '-t', '15', '-vn',
            '-c:a', 'libopus', '-b:a', '64k', '-ac', '1', '-ar', '48000',
            '-avoid_negative_ts', 'make_zero',
            outPath
        ]);
        return fs.readFileSync(outPath);
    } finally {
        safeUnlink(inPath, outPath);
    }
}

async function textToOggOpus(text, lang = 'en') {
    const url = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(text.slice(0, 200))}&tl=${lang}&client=tw-ob`;
    const { data } = await axios.get(url, {
        responseType: 'arraybuffer',
        headers: { 'User-Agent': 'Mozilla/5.0' },
        timeout: 10000
    });
    return toOggOpus(Buffer.from(data), 'mp3');
}

async function sendSoundSticker(sock, jid, stickerBuffer, oggAudioBuffer, emoji = '🎵') {
    const brandedSticker = await addStickerExif(stickerBuffer);

    const [stickerMedia, audioMedia] = await Promise.all([
        prepareWAMessageMedia({ sticker: brandedSticker }, { upload: sock.waUploadToServer }),
        prepareWAMessageMedia({ audio: oggAudioBuffer, mimetype: 'audio/ogg; codecs=opus', ptt: false }, { upload: sock.waUploadToServer })
    ]);

    const rawPayload = buildSoundStickerPayload(stickerMedia.stickerMessage, audioMedia.audioMessage, emoji);
    const directPath = stickerMedia.stickerMessage.directPath;
    pendingSoundStickers.set(directPath, rawPayload);

    try {
        await sock.relayMessage(jid, { stickerMessage: stickerMedia.stickerMessage }, {});
    } finally {
        pendingSoundStickers.delete(directPath);
    }
}

const userStash = new Map();

function getValidStash(sender) {
    const s = userStash.get(sender);
    if (!s || Date.now() > s.expires) {
        userStash.delete(sender);
        return null;
    }
    return s;
}

module.exports = {
    name: 'sstick',
    aliases: ['soundsticker', 'audiosticker', 'ss'],
    category: 'media',
    description: 'Create a WhatsApp Sound Sticker from a video, text + sticker/photo, or sticker/photo + audio.',
    async execute(sock, m, args) {
        installEncodeHook();

        // Recursively locate media on direct message OR quoted message (handles ephemeral/viewOnce/LID wrappers)
        const media = findMediaPayload(m.quoted) || findMediaPayload(m.message) || findMediaPayload(m);

        if (!media) {
            if (!m.quoted) {
                return m.reply(
                    '🎵 *Techbros MD — Sound Sticker*\n\n' +
                    '• *1-Step Video:* Send or reply to a video with `.sstick`\n' +
                    '• *1-Step Talking Sticker:* Reply to a sticker/photo with `.sstick your text`\n' +
                    '• *2-Step Custom Audio:* Reply to a sticker/photo AND a voice note/MP3 with `.sstick` (in any order)'
                );
            }
            return m.reply('❌ Use `.sstick` on a *video*, *photo*, *sticker*, or *voice note/MP3*.');
        }

        const { mediaType } = media;
        const inputText = args.join(' ').trim();
        const hasSpeechText = /[a-zA-Z0-9]/.test(inputText);
        const emoji = (!hasSpeechText && inputText) ? inputText : '🎵';

        try {
            if (mediaType === 'videoMessage') {
                if (!getFfmpegPath()) {
                    return m.reply('❌ FFmpeg binary is missing on this host. Use *sticker/photo + voice note* instead.');
                }
                await m.reply('⏳ Making Sound Sticker...');
                const videoBuffer = await downloadPayloadBuffer(media);
                const stickerBuffer = await videoToAnimatedWebp(videoBuffer);

                let audioBuffer;
                if (hasSpeechText) {
                    audioBuffer = await textToOggOpus(inputText);
                } else {
                    try {
                        audioBuffer = await toOggOpus(videoBuffer, 'mp4');
                    } catch (_) {
                        userStash.set(m.sender, { type: 'sticker', buffer: stickerBuffer, expires: Date.now() + 180000 });
                        return m.reply('⚠️ Video has no sound! I saved it as a sticker—now reply to a *voice note or MP3* with `.sstick`.');
                    }
                }

                await sendSoundSticker(sock, m.chat, stickerBuffer, audioBuffer, emoji);
                return;
            }

            if (mediaType === 'stickerMessage' || mediaType === 'imageMessage') {
                const rawBuf = await downloadPayloadBuffer(media);
                const stickerBuffer = mediaType === 'imageMessage' ? await imageToWebp(rawBuf) : rawBuf;

                if (hasSpeechText) {
                    if (!getFfmpegPath()) {
                        return m.reply('❌ Talking stickers (TTS) need FFmpeg. Reply to a *voice note* with `.sstick` instead.');
                    }
                    await m.reply('⏳ Generating talking sticker...');
                    const ttsAudio = await textToOggOpus(inputText);
                    await sendSoundSticker(sock, m.chat, stickerBuffer, ttsAudio, '🗣️');
                    return;
                }

                const stash = getValidStash(m.sender);
                if (stash?.type === 'audio') {
                    await m.reply('⏳ Building your Sound Sticker...');
                    await sendSoundSticker(sock, m.chat, stickerBuffer, stash.buffer, emoji);
                    userStash.delete(m.sender);
                    return;
                }

                userStash.set(m.sender, { type: 'sticker', buffer: stickerBuffer, expires: Date.now() + 180000 });
                return m.reply('✅ Visual saved! Now reply to any *voice note or MP3* with `.sstick`.');
            }

            if (mediaType === 'audioMessage') {
                const rawAudio = await downloadPayloadBuffer(media);
                const oggAudio = await toOggOpus(rawAudio, 'audio');

                const stash = getValidStash(m.sender);
                if (stash?.type === 'sticker') {
                    await m.reply('⏳ Building your Sound Sticker...');
                    await sendSoundSticker(sock, m.chat, stash.buffer, oggAudio, emoji);
                    userStash.delete(m.sender);
                    return;
                }

                userStash.set(m.sender, { type: 'audio', buffer: oggAudio, expires: Date.now() + 180000 });
                return m.reply('✅ Audio saved! Now reply to any *sticker or photo* with `.sstick`.');
            }
        } catch (err) {
            console.error('[SSTICK ERROR]', err);
            return m.reply(`❌ Failed: ${err.message.split('\n')[0]}`);
        }
    }
};
