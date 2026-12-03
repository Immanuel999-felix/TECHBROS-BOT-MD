const axios = require('axios');

const API_BASE = 'https://juicewrldapi.com/juicewrld';
const SITE_URL = 'https://juicewrldapi.com';

const HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'
};

async function fetchJson(url, params = {}) {
    const { data } = await axios.get(url, { params, timeout: 15000, headers: HEADERS });
    return data;
}

async function fetchBuffer(url) {
    const { data } = await axios.get(url, {
        responseType: 'arraybuffer',
        timeout: 30000,
        headers: HEADERS
    });
    return Buffer.from(data);
}

async function fetchCoverBuffer(song, audioPath) {
    const candidates = [];

    // 1. Official Juice WRLD API embedded cover-art endpoint
    if (audioPath && !audioPath.startsWith('http')) {
        candidates.push(`${API_BASE}/files/cover-art/?path=${encodeURIComponent(audioPath)}`);
    }

    // 2. Any direct image field on the song/era object
    const raw = song.image_url || song.image || song.cover || song.era?.image_url || song.era?.image;
    if (raw) {
        candidates.push(raw.startsWith('http') ? raw : `${SITE_URL}${raw.startsWith('/') ? '' : '/'}${raw}`);
    }

    for (const url of candidates) {
        try {
            const res = await axios.get(url, {
                responseType: 'arraybuffer',
                timeout: 15000,
                headers: HEADERS
            });
            const contentType = String(res.headers['content-type'] || '');
            const buf = Buffer.from(res.data);
            if (buf.length > 500 && contentType.startsWith('image/')) {
                return buf;
            }
        } catch (_) {}
    }

    return null;
}

async function sendJuiceTrack(sock, m, song) {
    const title = song.name || song.title || 'Unknown Track';
    const era = song.era?.name || song.era || 'Unknown Era';
    const prod = song.producers || song.producer || 'Unknown';

    const audioPath = song.path || song.file_path || song.audio_url;
    const downloadUrl = audioPath?.startsWith('http')
        ? audioPath
        : audioPath
            ? `${API_BASE}/files/download/?path=${encodeURIComponent(audioPath)}`
            : null;

    if (!downloadUrl) {
        return m.reply(`❌ No audio file available for *${title}*.`);
    }

    const [audioBuffer, coverBuf] = await Promise.all([
        fetchBuffer(downloadUrl),
        fetchCoverBuffer(song, audioPath)
    ]);

    if (!audioBuffer?.length) {
        return m.reply(`❌ Failed to download audio for *${title}*.`);
    }

    const quoteOpt = { quoted: m.raw || m };
    const caption =
        `🎵 *${title}*\n` +
        `📀 *Era:* ${era} • 🎹 *Prod:* ${prod}\n` +
        `🔗 ${SITE_URL}\n` +
        `_999 Forever_`;

    // 1. Full-size embedded cover photo + clickable link (2 ticks everywhere)
    if (coverBuf) {
        await sock.sendMessage(m.chat, { image: coverBuf, caption }, quoteOpt);
    } else {
        await sock.sendMessage(m.chat, { text: caption }, quoteOpt);
    }

    // 2. Clean audio payload (2 ticks guaranteed)
    await sock.sendMessage(
        m.chat,
        {
            audio: audioBuffer,
            mimetype: 'audio/mpeg',
            fileName: `${title.replace(/[\\/:*?"<>|]/g, '')}.mp3`,
            ptt: false
        },
        quoteOpt
    );
}

module.exports = {
    name: 'juice',
    aliases: ['jradio', 'jplay', 'jlyrics', 'jeras', 'jstats'],
    category: 'media',
    description: 'Juice WRLD API suite (.juice, .jradio, .jlyrics, .jeras, .jstats)',

    async execute(sock, m, args = []) {
        const prefix = process.env.PREFIX || '.';
        const cmd = ((m.body || m.text || '').trim().split(/\s+/)[0] || '')
            .slice(prefix.length)
            .toLowerCase();
        const query = args.join(' ').trim();

        const msgKey = m.raw?.key || m.key;
        if (msgKey) {
            sock.sendMessage(m.chat, { react: { text: '🎵', key: msgKey } }).catch(() => {});
        }

        try {
            if (cmd === 'jradio') {
                const song = await fetchJson(`${API_BASE}/radio/random/`);
                if (!song) return m.reply('❌ Could not fetch a random track right now.');
                await sendJuiceTrack(sock, m, song);
                if (msgKey) sock.sendMessage(m.chat, { react: { text: '✅', key: msgKey } }).catch(() => {});
                return;
            }

            if (cmd === 'jeras') {
                const data = await fetchJson(`${API_BASE}/eras/`);
                const list = Array.isArray(data) ? data : data?.results || [];
                if (!list.length) return m.reply('❌ No eras found.');
                const text =
                    `💿 *Juice WRLD Eras*\n\n` +
                    list.map((e, i) => `${i + 1}. *${e.name}*${e.time_frame ? ` (${e.time_frame})` : ''}`).join('\n');
                return m.reply(text);
            }

            if (cmd === 'jstats') {
                const stats = await fetchJson(`${API_BASE}/stats/`);
                const lines = Object.entries(stats || {})
                    .map(([k, v]) => `• *${k.replace(/_/g, ' ')}:* ${v}`)
                    .join('\n');
                return m.reply(`📊 *Juice WRLD Archive Stats*\n\n${lines || 'No stats available.'}`);
            }

            if (cmd === 'jlyrics') {
                if (!query) return m.reply('❌ Usage: `.jlyrics <song name>`');
                const data = await fetchJson(`${API_BASE}/songs/`, { search: query });
                const song = (data?.results || data || [])[0];
                if (!song) return m.reply(`❌ No song found for *${query}*.`);
                const lyrics = song.lyrics || 'No lyrics stored for this track.';
                return m.reply(`📝 *${song.name || query}*\n\n${lyrics}`);
            }

            if (!query) {
                return m.reply(
                    `🎧 *Juice WRLD Commands*\n` +
                    `• \`.juice <song>\` — Search & play a track\n` +
                    `• \`.jradio\` — Play a random track\n` +
                    `• \`.jlyrics <song>\` — Get lyrics\n` +
                    `• \`.jeras\` — List eras\n` +
                    `• \`.jstats\` — Archive stats`
                );
            }

            const data = await fetchJson(`${API_BASE}/songs/`, { search: query });
            const song = (data?.results || data || [])[0];
            if (!song) return m.reply(`❌ No Juice WRLD track found for *${query}*.`);

            await sendJuiceTrack(sock, m, song);
            if (msgKey) sock.sendMessage(m.chat, { react: { text: '✅', key: msgKey } }).catch(() => {});
        } catch (err) {
            console.error('[JUICE ERROR]:', err.message || err);
            if (msgKey) sock.sendMessage(m.chat, { react: { text: '❌', key: msgKey } }).catch(() => {});
            return m.reply(`❌ Juice API error: ${(err.message || 'Request failed').split('\n')[0]}`);
        }
    }
};
