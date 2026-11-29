const fs = require('fs');
const axios = require('axios');
const sharp = require('sharp');
const {
    prepareWAMessageMedia,
    downloadMediaMessage,
    proto
} = require('@whiskeysockets/baileys');
const { getFfmpegPath, runFfmpeg, tempFile, safeUnlink, addStickerExif } = require('../../utils/ffmpeg');

const MAX_STICKER_BYTES = 495 * 1024;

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

async function downloadTargetMedia(m, useQuoted) {
    const target = useQuoted ? m.quoted : m;

    if (typeof target?.download === 'function') {
        const buf = await target.download();
        if (Buffer.isBuffer(buf)) return buf;
    }

    const rawMsg = useQuoted
        ? (m.quoted?.message ||
           m.quoted?.fakeObj?.message ||
           m.message?.extendedTextMessage?.contextInfo?.quotedMessage ||
           (m.quoted?.msg && m.quoted?.type ? { [m.quoted.type]: m.quoted.msg } : null))
        : (m.message || (m.msg && m.type ? { [m.type]: m.msg } : null));

    if (!rawMsg) throw new Error('Could not extract media payload.');

    return downloadMediaMessage(
        { key: target?.key || m.key, message: rawMsg },
        'buffer',
        {}
    );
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

        const isDirectMedia = ['videoMessage', 'imageMessage'].includes(m.type);
        const useQuoted = !isDirectMedia && Boolean(m.quoted);
        const mediaType = useQuoted ? m.quoted.type : m.type;

        if (!isDirectMedia && !m.quoted) {
            return m.reply(
                '🎵 *Techbros MD — Sound Sticker*\n\n' +
                '• *1-Step Video:* Send or reply to a video with `.sstick`\n' +
                '• *1-Step Talking Sticker:* Reply to a sticker/photo with `.sstick your text`\n' +
                '• *2-Step Custom Audio:* Reply to a sticker/photo AND a voice note/MP3 with `.sstick` (in any order)'
            );
        }

        const inputText = args.join(' ').trim();
        const hasSpeechText = /[a-zA-Z0-9]/.test(inputText);
        const emoji = (!hasSpeechText && inputText) ? inputText : '🎵';

        try {
            if (mediaType === 'videoMessage') {
                if (!getFfmpegPath()) {
                    return m.reply('❌ FFmpeg binary is missing on this host. Use *sticker/photo + voice note* instead.');
                }
                await m.reply('⏳ Making Sound Sticker...');
                const videoBuffer = await downloadTargetMedia(m, useQuoted);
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
                const rawBuf = await downloadTargetMedia(m, useQuoted);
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
                const rawAudio = await downloadTargetMedia(m, useQuoted);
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

            return m.reply('❌ Use `.sstick` on a *video*, *photo*, *sticker*, or *voice note/MP3*.');
        } catch (err) {
            console.error('[SSTICK ERROR]', err);
            return m.reply(`❌ Failed: ${err.message.split('\n')[0]}`);
        }
    }
};
