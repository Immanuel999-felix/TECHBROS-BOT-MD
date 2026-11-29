const axios = require('axios');
const { getUiMode, setUiMode, sendChoice } = require('../../utils/ui');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36';
const MAX_BYTES = Number(process.env.MAX_DL_MB || 50) * 1024 * 1024;

let btch = null; try { btch = require('btch-downloader'); } catch (_) {}
let vreden = null; try { vreden = require('@vreden/youtube_scraper'); } catch (_) {}
let yts = null; try { yts = require('yt-search'); } catch (_) {}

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
    const mime = String(res.headers['content-type'] || 'audio/mpeg').toLowerCase();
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

function pickUrl(obj, isAudio) {
    if (!obj || typeof obj !== 'object') return null;
    const keys = isAudio
        ? ['download_url', 'dl_url', 'downloadUrl', 'audio_url', 'mp3', 'audio', 'dl', 'url', 'link']
        : ['download_url', 'dl_url', 'downloadUrl', 'video_url', 'mp4', 'video', 'dl', 'url', 'link'];

    const containers = [obj, obj.result, obj.data, obj.result?.download, obj.data?.download, obj.download];
    for (const c of containers) {
        if (!c || typeof c !== 'object') continue;
        for (const k of keys) {
            const v = c[k];
            if (typeof v === 'string' && /^https?:\/\//i.test(v) && !/youtube\.com|youtu\.be/i.test(v)) {
                return v;
            }
        }
    }
    return null;
}

function getCustomApis(isAudio) {
    const raw = isAudio ? process.env.YT_AUDIO_APIS : process.env.YT_VIDEO_APIS;
    if (!raw) return [];
    try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed.filter(Boolean);
    } catch (_) {}
    return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

async function searchYouTube(query) {
    if (yts) {
        const v = (await yts(query))?.videos?.[0];
        if (v) return { title: v.title, url: v.url, duration: v.timestamp || '', author: v.author?.name || '', thumbnail: v.thumbnail || '' };
    }
    if (vreden?.search) {
        try {
            const res = await vreden.search(query);
            const v = (res?.results || res?.data || res)?.[0];
            if (v?.url) return { title: v.title, url: v.url, duration: v.timestamp || '', author: v.author?.name || '', thumbnail: v.thumbnail || v.image || '' };
        } catch (_) {}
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

async function downloadYouTubeMedia(ytUrl, isAudio) {
    const enc = encodeURIComponent(ytUrl);
    const format = isAudio ? 'mp3' : 'mp4';
    const errors = [];

    const restEndpoints = [
        ...getCustomApis(isAudio).map((tpl, i) => ({
            name: `custom-${i + 1}`,
            url: tpl.replace(/\{url\}/g, enc)
        })),
        { name: 'davidcyril', url: `https://apis.davidcyriltech.my.id/download/yt${format}?url=${enc}` },
        { name: 'siputzx', url: `https://api.siputzx.my.id/api/d/yt${format}?url=${enc}` },
        { name: 'giftedtech', url: `https://api.giftedtech.co.ke/api/download/yt${format}?apikey=gifted&url=${enc}` },
        { name: 'agatz', url: `https://api.agatz.xyz/api/yt${format}?url=${enc}` },
        { name: 'vreden-api', url: `https://api.vreden.my.id/api/yt${format}?url=${enc}` },
        { name: 'elitepro', url: `https://eliteprotech-apis.zone.id/ytdown?url=${enc}&format=${format}` }
    ];

    // 1. Try public REST API chain
    for (const ep of restEndpoints) {
        try {
            const { data } = await axios.get(ep.url, { timeout: 15000, headers: { 'User-Agent': UA } });
            const dlUrl = pickUrl(data, isAudio);
            if (!dlUrl) throw new Error('No download URL in response');

            const { buffer } = await downloadBuffer(dlUrl, true);
            const meta = data?.result || data?.data || data || {};
            return {
                buffer,
                title: meta.title || meta.metadata?.title,
                thumbnail: meta.thumbnail || meta.thumb || meta.image || meta.metadata?.thumbnail
            };
        } catch (e) {
            errors.push(`${ep.name}: ${e.message}`);
        }
    }

    // 2. Fallback: btch-downloader
    if (btch?.youtube) {
        try {
            const d = await btch.youtube(ytUrl);
            const dlUrl = pickUrl(d, isAudio);
            if (!dlUrl) throw new Error('No URL');
            const { buffer } = await downloadBuffer(dlUrl, true);
            const r = d?.result || d;
            return { buffer, title: r?.title, thumbnail: r?.thumb || r?.thumbnail };
        } catch (e) {
            errors.push(`btch: ${e.message}`);
        }
    }

    // 3. Fallback: @vreden/youtube_scraper (guarded against null decode crash)
    if (vreden) {
        try {
            const d = isAudio ? await vreden.ytmp3(ytUrl, 128) : await vreden.ytmp4(ytUrl, 360);
            const dlUrl = pickUrl(d, isAudio);
            if (!dlUrl) throw new Error('No URL');
            const { buffer } = await downloadBuffer(dlUrl, true);
            return { buffer, title: d?.metadata?.title || d?.title, thumbnail: d?.metadata?.thumbnail };
        } catch (e) {
            errors.push(`vreden: ${e.message}`);
        }
    }

    console.error('[YT FAILOVER LOG]:', errors.join(' | '));
    throw new Error('All YouTube providers are busy or rate-limited right now. Try again in a moment.');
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
        await m.reply(`❌ Download failed: ${err.message.split('\n')[0]}`);
    }
}

module.exports = {
    name: 'download',
    aliases: ['play', 'song', 'video', 'ytmp3', 'ytmp4', 'audiodoc', 'videodoc', 'dlpick', 'uimode', 'setui', 'tt', 'tiktok', 'ig', 'insta', 'gitclone', 'git'],
    category: 'download',
    description: 'Downloader with Button/Number UI switch & Document support.',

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

        if (!query) {
            return m.reply(`📥 *${botName} Downloader*\n• \`${prefix}play <song>\` (Picker: Audio/Video/Doc)\n• \`${prefix}audiodoc <song>\` | \`${prefix}videodoc <title>\`\n• \`${prefix}tt <link>\` | \`${prefix}ig <link>\` | \`${prefix}gitclone <url>\`\n• \`${prefix}uimode button|number\` (Now: *${getUiMode()}*)`);
        }

        try {
            // --- INTERACTIVE PICKER (.play / .video / .song) ---
            if (['play', 'song', 'video'].includes(cmd)) {
                react(sock, m, '🔎');
                const isYt = /(?:youtube\.com|youtu\.be)/i.test(query);
                const meta = isYt ? { url: query, title: 'YouTube Media', author: '', duration: '', thumbnail: '' } : await searchYouTube(query);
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

            // --- DIRECT ONE-SHOT SHORTCUTS ---
            if (['ytmp3', 'ytmp4', 'audiodoc', 'videodoc'].includes(cmd)) {
                const isYt = /(?:youtube\.com|youtu\.be)/i.test(query);
                const meta = isYt ? { url: query, title: 'YouTube' } : await searchYouTube(query);
                const modeMap = { ytmp3: 'audio', ytmp4: 'video', audiodoc: 'audiodoc', videodoc: 'videodoc' };
                return deliverYouTube(sock, m, modeMap[cmd], meta);
            }

            if (['tt', 'tiktok'].includes(cmd)) {
                if (!/tiktok\.com/i.test(query)) return m.reply('❌ Send a valid TikTok URL.');
                react(sock, m, '⏳');
                const { data } = await axios.post('https://www.tikwm.com/api/', null, { params: { url: query, hd: 1 }, timeout: 15000 });
                const d = data?.data;
                if (!d?.hdplay && !d?.play) throw new Error('TikTok download failed');
                const { buffer } = await downloadBuffer(d.hdplay || d.play, true);
                await sock.sendMessage(m.chat, { video: buffer, mimetype: 'video/mp4', caption: `🎵 *TikTok*\n${d.author?.nickname ? `👤 ${d.author.nickname}\n` : ''}${(d.title || '').slice(0, 180)}\n_${botName}_` }, { quoted: m.raw || m });
                return react(sock, m, '✅');
            }

            if (['ig', 'insta'].includes(cmd)) {
                if (!/instagram\.com/i.test(query)) return m.reply('❌ Send a valid Instagram URL.');
                if (!btch?.igdl) throw new Error('Install btch-downloader for Instagram');
                react(sock, m, '⏳');
                const res = await btch.igdl(query);
                const items = (Array.isArray(res) ? res : (res?.result || [])).slice(0, 5);
                if (!items.length) throw new Error('No Instagram media found');
                for (let i = 0; i < items.length; i++) {
                    const { buffer, mime } = await downloadBuffer(items[i].url, true);
                    const cap = i === 0 ? `📸 *Instagram*\n_${botName}_` : '';
                    await sock.sendMessage(m.chat, mime.includes('video') ? { video: buffer, mimetype: 'video/mp4', caption: cap } : { image: buffer, caption: cap }, { quoted: m.raw || m });
                }
                return react(sock, m, '✅');
            }

            if (['gitclone', 'git'].includes(cmd)) {
                const match = query.match(/github\.com\/([^/\s]+)\/([^/\s#?]+)/i);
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
        } catch (err) {
            react(sock, m, '❌');
            console.error(`[DL ${cmd} ERROR]:`, err.message);
            await m.reply(`❌ Download failed: ${err.message.split('\n')[0]}`);
        }
    }
};
