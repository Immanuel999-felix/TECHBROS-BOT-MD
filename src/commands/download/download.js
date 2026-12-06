const axios = require('axios');
const { getUiMode, setUiMode, sendChoice } = require('../../utils/ui');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36';
const MAX_BYTES = Number(process.env.MAX_DL_MB || 50) * 1024 * 1024;

let btch = null; try { btch = require('btch-downloader'); } catch (_) {}
let yts = null; try { yts = require('yt-search'); } catch (_) {}
let alldl = null; try { ({ alldl } = require('rahad-all-downloader-v2')); } catch (_) {}

let innertubeClient = null;
async function getInnertube() {
    if (innertubeClient) return innertubeClient;
    const { Innertube } = await import('youtubei.js');
    innertubeClient = await Innertube.create({ retrieve_player: true });
    return innertubeClient;
}

function extractVideoId(url) {
    const m = String(url).match(/(?:v=|youtu\.be\/|shorts\/|embed\/)([a-zA-Z0-9_-]{11})/);
    return m ? m[1] : null;
}

function extractUrl(m, query) {
    const quoted = (m.quoted?.text || m.quoted?.body || '').trim();
    const match = (query || quoted).match(/https?:\/\/[^\s]+/i);
    return match ? match[0] : null;
}

const react = (sock, m, emoji) => {
    const key = m.key || m.raw?.key;
    if (key) sock.sendMessage(m.chat, { react: { text: emoji, key } }).catch(() => {});
};

async function downloadBuffer(url, expectMedia = false) {
    const res = await axios.get(url, {
        responseType: 'arraybuffer',
        timeout: 45000,
        maxRedirects: 5,
        maxContentLength: MAX_BYTES,
        maxBodyLength: MAX_BYTES,
        headers: { 'User-Agent': UA }
    });
    const mime = String(res.headers['content-type'] || 'application/octet-stream').toLowerCase();
    const buffer = Buffer.from(res.data);

    if (expectMedia && (mime.includes('text/html') || mime.includes('application/json') || buffer.length < 4096)) {
        throw new Error(`Invalid media response (${mime}, ${buffer.length} bytes)`);
    }
    return { buffer, mime };
}

async function fetchThumb(url) {
    if (!url) return undefined;
    try {
        const res = await axios.get(url, { responseType: 'arraybuffer', timeout: 8000, headers: { 'User-Agent': UA } });
        return Buffer.from(res.data);
    } catch (_) { return undefined; }
}

async function searchYouTube(query) {
    if (yts) {
        const v = (await yts(query))?.videos?.[0];
        if (v) return { title: v.title, url: v.url, duration: v.timestamp || '', author: v.author?.name || '', thumbnail: v.thumbnail || '' };
    }
    const { data: html } = await axios.get(`https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`, {
        timeout: 12000, headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' }
    });
    const m = html.match(/var ytInitialData\s*=\s*(\{.+?\});<\/script>/);
    if (!m) throw new Error('YouTube search failed');
    const secs = JSON.parse(m[1])?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
    for (const sec of secs) {
        for (const item of (sec?.itemSectionRenderer?.contents || [])) {
            const v = item.videoRenderer;
            if (v?.videoId) return {
                title: v.title?.runs?.[0]?.text || 'YouTube', url: `https://youtu.be/${v.videoId}`,
                duration: v.lengthText?.simpleText || '', author: v.ownerText?.runs?.[0]?.text || '',
                thumbnail: v.thumbnail?.thumbnails?.pop()?.url || ''
            };
        }
    }
    throw new Error('No YouTube results found');
}

async function downloadViaPiped(videoId, isAudio) {
    const instances = [
        'https://pipedapi.kavin.rocks',
        'https://pipedapi.adminforge.de',
        'https://api.piped.private.coffee'
    ];
    const errs = [];

    for (const base of instances) {
        try {
            const { data } = await axios.get(`${base}/streams/${videoId}`, {
                timeout: 12000,
                headers: { 'User-Agent': UA }
            });
            const list = isAudio
                ? (data?.audioStreams || []).sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))
                : (data?.videoStreams || []).filter((s) => !s.videoOnly);

            const pick = list[0];
            if (!pick?.url) throw new Error('No stream');

            const { buffer } = await downloadBuffer(pick.url, true);
            return { buffer, title: data.title, thumbnail: data.thumbnailUrl };
        } catch (e) {
            errs.push(`${new URL(base).hostname}: ${e.message}`);
        }
    }
    throw new Error(errs.join('; '));
}

async function downloadViaPublicApis(ytUrl, isAudio) {
    const endpoints = isAudio
        ? [
            `https://api.davidcyriltech.my.id/download/ytmp3?url=${encodeURIComponent(ytUrl)}`,
            `https://api.siputzx.my.id/api/d/ytmp3?url=${encodeURIComponent(ytUrl)}`
        ]
        : [
            `https://api.davidcyriltech.my.id/download/ytmp4?url=${encodeURIComponent(ytUrl)}`,
            `https://api.siputzx.my.id/api/d/ytmp4?url=${encodeURIComponent(ytUrl)}`
        ];

    const errs = [];
    for (const ep of endpoints) {
        try {
            const { data } = await axios.get(ep, { timeout: 20000, headers: { 'User-Agent': UA } });
            const dlUrl =
                data?.result?.download_url ||
                data?.result?.url ||
                data?.data?.dl ||
                data?.data?.url ||
                data?.download_url ||
                data?.url;

            if (!dlUrl || !/^https?:\/\//i.test(dlUrl)) throw new Error('No download URL');
            const { buffer } = await downloadBuffer(dlUrl, true);
            return {
                buffer,
                title: data?.result?.title || data?.data?.title,
                thumbnail: data?.result?.thumbnail || data?.data?.thumbnail
            };
        } catch (e) {
            errs.push(`${new URL(ep).hostname}: ${e.message}`);
        }
    }
    throw new Error(errs.join('; '));
}

async function downloadYouTubeMedia(ytUrl, isAudio) {
    const videoId = extractVideoId(ytUrl);
    if (!videoId) throw new Error('Invalid YouTube URL');

    const errors = [];

    try { return await downloadViaPiped(videoId, isAudio); } catch (e) { errors.push(`piped: ${e.message}`); }
    try { return await downloadViaPublicApis(ytUrl, isAudio); } catch (e) { errors.push(`apis: ${e.message}`); }

    try {
        const yt = await getInnertube();
        for (const client of ['ANDROID', 'IOS', 'TV']) {
            try {
                const info = await yt.getBasicInfo(videoId, { client });
                const status = info.playability_status?.status;
                if (status && status !== 'OK') {
                    throw new Error(`${status}: ${info.playability_status?.reason || 'blocked'}`);
                }
                const format = info.chooseFormat({
                    type: isAudio ? 'audio' : 'video+audio',
                    quality: 'best'
                });
                const dlUrl = format?.decipher(yt.session.player);
                if (!dlUrl) throw new Error('No stream URL');

                const { buffer } = await downloadBuffer(dlUrl, true);
                return {
                    buffer,
                    title: info.basic_info?.title || 'YouTube Media',
                    thumbnail: info.basic_info?.thumbnail?.[0]?.url
                };
            } catch (e) {
                errors.push(`${client}: ${e.message}`);
            }
        }
    } catch (e) {
        errors.push(`innertube: ${e.message}`);
    }

    console.error('[YT DL FAILOVER]:', errors.join(' | '));
    throw new Error('YouTube download failed on all providers.');
}

async function deliverYouTube(sock, m, mode, meta) {
    const botName = process.env.BOT_NAME || 'TECHBROS-MD ❄️';
    const isAudio = mode === 'audio' || mode === 'audiodoc';
    const isDoc = mode === 'audiodoc' || mode === 'videodoc';
    react(sock, m, '⏳');

    try {
        const [dl, thumb] = await Promise.all([
            downloadYouTubeMedia(meta.url, isAudio),
            fetchThumb(meta.thumbnail)
        ]);

        const finalThumb = thumb || await fetchThumb(dl.thumbnail);
        const title = (meta.title && meta.title !== 'YouTube' && meta.title !== 'YouTube Media')
            ? meta.title
            : (dl.title || 'Media');
        const safeName = title.replace(/[^\w\s-]/g, '').slice(0, 50) || 'techbros_media';
        const info = [meta.author, meta.duration].filter(Boolean).join(' • ') || botName;
        const quoted = m.raw || m;

        if (isDoc) {
            await sock.sendMessage(m.chat, {
                document: dl.buffer,
                mimetype: isAudio ? 'audio/mpeg' : 'video/mp4',
                fileName: `${safeName}.${isAudio ? 'mp3' : 'mp4'}`,
                jpegThumbnail: finalThumb,
                caption: `📁 *${title}*\n_${info}_`
            }, { quoted });
        } else if (isAudio) {
            await sock.sendMessage(m.chat, {
                audio: dl.buffer,
                mimetype: 'audio/mpeg',
                fileName: `${safeName}.mp3`,
                contextInfo: {
                    externalAdReply: {
                        title: title.slice(0, 60),
                        body: info.slice(0, 80),
                        mediaType: 1,
                        renderLargerThumbnail: true,
                        thumbnail: finalThumb,
                        sourceUrl: meta.url
                    }
                }
            }, { quoted });
        } else {
            await sock.sendMessage(m.chat, {
                video: dl.buffer,
                mimetype: 'video/mp4',
                caption: `🎬 *${title}*\n_${info}_`
            }, { quoted });
        }
        react(sock, m, '✅');
    } catch (err) {
        react(sock, m, '❌');
        console.error('[YT DL ERROR]:', err.message);
        await m.reply(`❌ Download failed: ${err.message.split('\n')[0]}`);
    }
}

// --- UNIVERSAL SOCIAL DOWNLOADER (TikTok, IG, FB, X, Pinterest, Threads, Reddit, etc.) ---
async function resolveUniversalMedia(url, isAudio = false) {
    const errors = [];

    // 1. Primary: rahad-all-downloader-v2
    if (alldl) {
        try {
            const res = await alldl(url, { quality: isAudio ? 'audio' : 'high', retries: 2 });
            const d = res?.data || res || {};
            const mediaUrl = isAudio
                ? (d.audioUrl || d.music || d.videoUrl || d.url)
                : (d.videoUrl || d.hd || d.sd || d.imageUrl || d.url);

            if (mediaUrl && /^https?:\/\//i.test(mediaUrl)) {
                return {
                    items: [mediaUrl],
                    title: d.title || 'Downloaded Media',
                    source: d.source || 'Social Media'
                };
            }
            if (Array.isArray(d.images) && d.images.length) {
                return { items: d.images.slice(0, 5), title: d.title || 'Media', source: d.source || 'Social Media' };
            }
        } catch (e) {
            errors.push(`alldl: ${e.message}`);
        }
    }

    // 2. Fallback: btch-downloader (platform-specific)
    if (btch) {
        try {
            if (/(?:facebook\.com|fb\.watch)/i.test(url) && btch.fbdown) {
                const r = await btch.fbdown(url);
                const pick = r?.HD || r?.Normal_video || r?.hd || r?.sd || r?.url;
                if (pick) return { items: [pick], title: r?.title || 'Facebook Video', source: 'Facebook' };
            } else if (/(?:twitter\.com|x\.com)/i.test(url) && btch.twitter) {
                const r = await btch.twitter(url);
                const pick = r?.url?.[0]?.hd || r?.url?.[0]?.sd || r?.HD || r?.url;
                if (pick) return { items: [pick], title: r?.title || 'X / Twitter', source: 'X' };
            } else if (/instagram\.com/i.test(url) && btch.igdl) {
                const r = await btch.igdl(url);
                const list = (Array.isArray(r) ? r : (r?.result || [])).map((x) => x.url).filter(Boolean).slice(0, 5);
                if (list.length) return { items: list, title: 'Instagram', source: 'Instagram' };
            } else if (/tiktok\.com/i.test(url) && btch.ttdl) {
                const r = await btch.ttdl(url);
                const pick = isAudio ? (r?.audio?.[0] || r?.audio) : (r?.video?.[0] || r?.video);
                if (pick) return { items: [pick], title: r?.title || 'TikTok', source: 'TikTok' };
            } else if (btch.aio) {
                const r = await btch.aio(url);
                const pick = r?.url || r?.medias?.[0]?.url;
                if (pick) return { items: [pick], title: r?.title || 'Media', source: 'Universal' };
            }
        } catch (e) {
            errors.push(`btch: ${e.message}`);
        }
    }

    throw new Error(errors.length ? errors.join(' | ') : 'Install rahad-all-downloader-v2 for universal downloads');
}

async function deliverUniversal(sock, m, url, isAudio = false) {
    const botName = process.env.BOT_NAME || 'TECHBROS-MD ❄️';
    const quoted = m.raw || m;
    react(sock, m, '⏳');

    const resolved = await resolveUniversalMedia(url, isAudio);
    const title = String(resolved.title || 'Media').slice(0, 140);
    const safeName = title.replace(/[^\w\s-]/g, '').slice(0, 50) || 'techbros_media';

    for (let i = 0; i < resolved.items.length; i++) {
        const { buffer, mime } = await downloadBuffer(resolved.items[i], true);
        const cap = i === 0 ? `📥 *${resolved.source}*\n${title}\n_${botName}_` : '';

        if (isAudio || mime.includes('audio')) {
            await sock.sendMessage(m.chat, {
                audio: buffer,
                mimetype: 'audio/mpeg',
                fileName: `${safeName}.mp3`
            }, { quoted });
        } else if (mime.includes('image')) {
            await sock.sendMessage(m.chat, { image: buffer, caption: cap }, { quoted });
        } else {
            await sock.sendMessage(m.chat, { video: buffer, mimetype: 'video/mp4', caption: cap }, { quoted });
        }
    }
    react(sock, m, '✅');
}

module.exports = {
    name: 'download',
    aliases: [
        'dl', 'alldl', 'media',
        'play', 'song', 'video', 'ytmp3', 'ytmp4', 'audiodoc', 'videodoc', 'dlpick',
        'uimode', 'setui',
        'tt', 'tiktok', 'ig', 'insta', 'fb', 'facebook', 'x', 'twitter', 'pin', 'pinterest', 'threads', 'reddit',
        'gitclone', 'git'
    ],
    category: 'download',
    description: 'Universal downloader (YT, TikTok, IG, FB, X, Pinterest, GitHub) with Button/Number UI.',

    async execute(sock, m, args) {
        const prefix = process.env.PREFIX || '.';
        const botName = process.env.BOT_NAME || 'TECHBROS-MD ❄️';
        const cmd = ((m.body || m.text || '').trim().split(/\s+/)[0] || '').slice(prefix.length).toLowerCase();
        const query = args.join(' ').trim();

        // --- UI MODE SWITCH (.uimode button | number) ---
        if (['uimode', 'setui'].includes(cmd)) {
            const val = (args[0] || '').toLowerCase();
            if (!['button', 'number'].includes(val)) {
                return m.reply(`🎛️ *Current UI Mode:* \`${getUiMode().toUpperCase()}\`\n\nSwitch with:\n• \`${prefix}uimode button\`\n• \`${prefix}uimode number\``);
            }
            const next = setUiMode(val);
            return m.reply(`✅ UI Mode switched to *${next.toUpperCase()}*.`);
        }

        // --- BUTTON CALLBACK HANDLER (.dlpick <mode> <url>) ---
        if (cmd === 'dlpick') {
            const [mode, url] = args;
            if (!mode || !url) return;
            return deliverYouTube(sock, m, mode, { url, title: 'YouTube' });
        }

        const extractedUrl = extractUrl(m, query);

        if (!query && !extractedUrl) {
            return m.reply(
                `📥 *${botName} Universal Downloader*\n` +
                `• \`${prefix}dl <any link>\` — Auto-detect (TT, IG, FB, X, YT, Pin, etc.)\n` +
                `• \`${prefix}dl mp3 <link>\` — Audio only\n` +
                `• \`${prefix}play <song>\` — YouTube Picker (Audio/Video/Doc)\n` +
                `• \`${prefix}audiodoc <song>\` | \`${prefix}videodoc <title>\`\n` +
                `• \`${prefix}tt\` | \`${prefix}ig\` | \`${prefix}fb\` | \`${prefix}x\` | \`${prefix}pin\` | \`${prefix}gitclone\`\n` +
                `• \`${prefix}uimode button|number\` (Now: *${getUiMode()}*)`
            );
        }

        try {
            // --- INTERACTIVE PICKER (.play / .video / .song) ---
            if (['play', 'song', 'video'].includes(cmd)) {
                react(sock, m, '🔎');
                const isYt = /(?:youtube\.com|youtu\.be)/i.test(query);
                const meta = isYt ? { url: extractedUrl || query, title: 'YouTube Media', author: '', duration: '', thumbnail: '' } : await searchYouTube(query);
                const thumb = await fetchThumb(meta.thumbnail);

                return sendChoice(sock, m, {
                    title: meta.title,
                    body: [meta.author && `👤 *Channel:* ${meta.author}`, meta.duration && `⏱️ *Duration:* ${meta.duration}`, `🔗 ${meta.url}`].filter(Boolean).join('\n'),
                    footer: botName,
                    image: thumb,
                    choices: [
                        { label: '🎵 Audio (MP3)', id: `${prefix}dlpick audio ${meta.url}`, onSelect: (r) => deliverYouTube(sock, r, 'audio', meta) },
                        { label: '📁 Audio Document', id: `${prefix}dlpick audiodoc ${meta.url}`, onSelect: (r) => deliverYouTube(sock, r, 'audiodoc', meta) },
                        { label: '🎬 Video (MP4)', id: `${prefix}dlpick video ${meta.url}`, onSelect: (r) => deliverYouTube(sock, r, 'video', meta) },
                        { label: '📦 Video Document', id: `${prefix}dlpick videodoc ${meta.url}`, onSelect: (r) => deliverYouTube(sock, r, 'videodoc', meta) }
                    ]
                });
            }

            // --- DIRECT ONE-SHOT YT SHORTCUTS ---
            if (['ytmp3', 'ytmp4', 'audiodoc', 'videodoc'].includes(cmd)) {
                const isYt = /(?:youtube\.com|youtu\.be)/i.test(query);
                const meta = isYt ? { url: extractedUrl || query, title: 'YouTube' } : await searchYouTube(query);
                const modeMap = { ytmp3: 'audio', ytmp4: 'video', audiodoc: 'audiodoc', videodoc: 'videodoc' };
                return deliverYouTube(sock, m, modeMap[cmd], meta);
            }

            // --- GITHUB REPO CLONE ---
            if (['gitclone', 'git'].includes(cmd)) {
                const match = (extractedUrl || query).match(/github\.com\/([^/\s]+)\/([^/\s#?]+)/i);
                if (!match) return m.reply('❌ Send a valid GitHub repo URL.');
                react(sock, m, '⏳');
                const [, owner, rawRepo] = match;
                const repo = rawRepo.replace(/\.git$/i, '');
                const headers = { 'User-Agent': UA, ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}) };
                const { data: meta } = await axios.get(`https://api.github.com/repos/${owner}/${repo}`, { headers, timeout: 15000 });
                const { buffer } = await downloadBuffer(`https://api.github.com/repos/${owner}/${repo}/zipball/${meta.default_branch || ''}`);
                await sock.sendMessage(m.chat, { document: buffer, mimetype: 'application/zip', fileName: `${repo}-${meta.default_branch || 'main'}.zip`, caption: `📦 *${meta.full_name}*\n⭐ ${meta.stargazers_count} | 🍴 ${meta.forks_count}\n_${botName}_` }, { quoted: m.raw || m });
                return react(sock, m, '✅');
            }

            // --- TIKTOK (tikwm primary -> universal fallback) ---
            if (['tt', 'tiktok'].includes(cmd)) {
                if (!extractedUrl || !/tiktok\.com/i.test(extractedUrl)) return m.reply('❌ Send or reply to a valid TikTok URL.');
                react(sock, m, '⏳');
                try {
                    const { data } = await axios.post('https://www.tikwm.com/api/', null, { params: { url: extractedUrl, hd: 1 }, timeout: 15000 });
                    const d = data?.data;
                    if (!d?.hdplay && !d?.play) throw new Error('tikwm empty');
                    const { buffer } = await downloadBuffer(d.hdplay || d.play, true);
                    await sock.sendMessage(m.chat, { video: buffer, mimetype: 'video/mp4', caption: `🎵 *TikTok*\n${d.author?.nickname ? `👤 ${d.author.nickname}\n` : ''}${(d.title || '').slice(0, 180)}\n_${botName}_` }, { quoted: m.raw || m });
                    return react(sock, m, '✅');
                } catch (_) {
                    return deliverUniversal(sock, m, extractedUrl, false);
                }
            }

            // --- UNIVERSAL HANDLER (.dl, .fb, .ig, .x, .pin, .threads, .reddit, .download) ---
            if (!extractedUrl) return m.reply('❌ Send or reply to a valid link.');
            const isAudio = args.some((a) => ['mp3', 'audio', '-a'].includes(a.toLowerCase()));

            // Route YouTube links inside .dl straight to your YT engine
            if (/(?:youtube\.com|youtu\.be)/i.test(extractedUrl)) {
                return deliverYouTube(sock, m, isAudio ? 'audio' : 'video', { url: extractedUrl, title: 'YouTube' });
            }

            return deliverUniversal(sock, m, extractedUrl, isAudio);
        } catch (err) {
            react(sock, m, '❌');
            console.error(`[DL ${cmd} ERROR]:`, err.message);
            await m.reply(`❌ Download failed: ${err.message.split('\n')[0]}`);
        }
    }
};
