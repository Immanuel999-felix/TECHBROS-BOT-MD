const fs = require('fs');
const path = require('path');
const axios = require('axios');

const BASE_URL = 'https://raw.githubusercontent.com/Realest-ice/TECHBROS-ASSETS/main';

const DEFAULT_MEDIA = {
    images: [
        `${BASE_URL}/techbros-cyber.jpg`,
        `${BASE_URL}/techbros-chrome.jpg`,
        `${BASE_URL}/techbros-og.jpeg`,
        `${BASE_URL}/lljw.jpg`
    ],
    videos: [
        `${BASE_URL}/techbros-intro.mp4`
    ],
    audios: [
        `${BASE_URL}/menu.mp3`
        // `${BASE_URL}/your-juice-track.mp3`
    ]
};

const BANNERS_DIR = path.join(__dirname, '../../assets/banners');
const VIDEOS_DIR = path.join(__dirname, '../../assets/videos');
const AUDIOS_DIR = path.join(__dirname, '../../assets/audios');
const mediaCache = new Map();

const isVideoUrl = (url) => /\.(mp4|mov|webm)(\?|$)/i.test(url);
const isAudioUrl = (url) => /\.(mp3|ogg|m4a|wav|opus)(\?|$)/i.test(url);

function getSources() {
    const envUrls = (process.env.MENU_MEDIA || '')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => /^https?:\/\//i.test(s));

    const images = envUrls.length
        ? envUrls.filter((u) => !isVideoUrl(u) && !isAudioUrl(u)).map((url) => ({ type: 'image', url }))
        : DEFAULT_MEDIA.images.map((url) => ({ type: 'image', url }));

    const videos = envUrls.length
        ? envUrls.filter((u) => isVideoUrl(u)).map((url) => ({ type: 'video', url }))
        : DEFAULT_MEDIA.videos.map((url) => ({ type: 'video', url }));

    const envAudios = (process.env.MENU_AUDIO || '')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => /^https?:\/\//i.test(s));

    const audios = envAudios.length
        ? envAudios.map((url) => ({ type: 'audio', url }))
        : DEFAULT_MEDIA.audios.map((url) => ({ type: 'audio', url }));

    if (!envUrls.length) {
        if (fs.existsSync(BANNERS_DIR)) {
            fs.readdirSync(BANNERS_DIR)
                .filter((f) => /\.(jpe?g|png|webp)$/i.test(f))
                .forEach((f) => images.push({ type: 'image', file: path.join(BANNERS_DIR, f) }));
        }
        if (fs.existsSync(VIDEOS_DIR)) {
            fs.readdirSync(VIDEOS_DIR)
                .filter((f) => /\.mp4$/i.test(f))
                .forEach((f) => videos.push({ type: 'video', file: path.join(VIDEOS_DIR, f) }));
        }
    }

    if (!envAudios.length && fs.existsSync(AUDIOS_DIR)) {
        fs.readdirSync(AUDIOS_DIR)
            .filter((f) => /\.(mp3|ogg|m4a|wav|opus)$/i.test(f))
            .forEach((f) => audios.push({ type: 'audio', file: path.join(AUDIOS_DIR, f) }));
    }

    return { images, videos, audios };
}

async function loadBuffer(item) {
    if (item.file) return fs.readFileSync(item.file);
    if (mediaCache.has(item.url)) return mediaCache.get(item.url);

    const res = await axios.get(item.url, { responseType: 'arraybuffer', timeout: 20000 });
    const buf = Buffer.from(res.data);
    mediaCache.set(item.url, buf);
    return buf;
}

async function getMedia(mode = process.env.MENU_MODE || 'mixed') {
    const { images, videos, audios } = getSources();
    const m = String(mode).toLowerCase();

    const pool = m === 'image' ? images
        : m === 'video' ? videos
        : m === 'audio' ? audios
        : m === 'text' ? []
        : [...images, ...videos];

    if (!pool.length) return null;
    const pick = pool[Math.floor(Math.random() * pool.length)];

    try {
        return { type: pick.type, buffer: await loadBuffer(pick) };
    } catch (err) {
        console.error('[MEDIA FETCH ERROR]:', err.message);
        return null;
    }
}

const getImage = async () => (await getMedia('image'))?.buffer || null;
const getVideo = async () => (await getMedia('video'))?.buffer || null;
const getAudio = async () => (await getMedia('audio'))?.buffer || null;

async function sendAudio(sock, jid, options = {}) {
    const { quoted, ptt = false } = options;
    const buffer = await getAudio();
    if (!buffer) return null;

    return sock.sendMessage(jid, {
        audio: buffer,
        mimetype: 'audio/mpeg',
        ptt
    }, quoted ? { quoted } : {});
}

async function sendBranded(sock, jid, caption, options = {}) {
    const { quoted, mode, withAudio = false, ptt = false } = options;
    const media = await getMedia(mode);

    let sent;
    if (!media) {
        sent = await sock.sendMessage(jid, { text: caption }, quoted ? { quoted } : {});
    } else {
        const payload = media.type === 'video'
            ? { video: media.buffer, gifPlayback: true, caption }
            : { image: media.buffer, caption };
        sent = await sock.sendMessage(jid, payload, quoted ? { quoted } : {});
    }

    if (withAudio) {
        await sendAudio(sock, jid, { quoted, ptt });
    }

    return sent;
}

module.exports = { getImage, getVideo, getAudio, getMedia, sendAudio, sendBranded };
