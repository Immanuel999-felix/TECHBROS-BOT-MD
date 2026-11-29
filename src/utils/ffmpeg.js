const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

let cachedBin = undefined;

function getFfmpegPath() {
    if (cachedBin !== undefined) return cachedBin;

    const candidates = [
        process.env.FFMPEG_PATH,
        (() => { try { return require('ffmpeg-static'); } catch (_) { return null; } })(),
        path.join(process.cwd(), 'node_modules', 'ffmpeg-static', 'ffmpeg'),
        path.join(process.cwd(), 'node_modules', 'ffmpeg-static', 'ffmpeg.exe'),
        (() => { try { return require('@ffmpeg-installer/ffmpeg')?.path; } catch (_) { return null; } })(),
        '/usr/bin/ffmpeg',
        '/usr/local/bin/ffmpeg'
    ];

    for (const bin of candidates) {
        if (typeof bin === 'string' && bin && fs.existsSync(bin)) {
            try { fs.chmodSync(bin, 0o755); } catch (_) {}
            cachedBin = bin;
            return cachedBin;
        }
    }

    cachedBin = null;
    return null;
}

function runFfmpeg(args, timeout = 45000) {
    const bin = getFfmpegPath();
    if (!bin) {
        return Promise.reject(new Error('FFmpeg binary not found on this host.'));
    }
    return new Promise((resolve, reject) => {
        execFile(bin, args, { timeout }, (err, _stdout, stderr) => {
            if (err) return reject(new Error(stderr || err.message));
            resolve();
        });
    });
}

function tempFile(ext) {
    return path.join(os.tmpdir(), `tb_media_${crypto.randomBytes(6).toString('hex')}.${ext}`);
}

function safeUnlink(...files) {
    for (const f of files) {
        if (f && fs.existsSync(f)) {
            try { fs.unlinkSync(f); } catch (_) {}
        }
    }
}

async function addStickerExif(webpBuffer, pack = process.env.BOT_NAME || 'TECHBROS-MD ❄️', author = 'Realest_ice') {
    try {
        const webp = require('node-webpmux');
        const img = new webp.Image();
        await img.load(webpBuffer);

        const json = {
            'sticker-pack-id': 'com.techbros.md',
            'sticker-pack-name': pack,
            'sticker-pack-publisher': author,
            'emojis': ['❄️']
        };

        const exifAttr = Buffer.from([
            0x49, 0x49, 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00,
            0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00,
            0x00, 0x00, 0x16, 0x00, 0x00, 0x00
        ]);
        const jsonBuf = Buffer.from(JSON.stringify(json), 'utf8');
        const exif = Buffer.concat([exifAttr, jsonBuf]);
        exif.writeUIntLE(jsonBuf.length, 14, 4);

        img.exif = exif;
        return await img.save(null);
    } catch (_) {
        return webpBuffer;
    }
}

module.exports = { getFfmpegPath, runFfmpeg, tempFile, safeUnlink, addStickerExif };
