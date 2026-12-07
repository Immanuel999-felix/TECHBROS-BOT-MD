process.env.YTDL_NO_UPDATE = '1';

const axios = require('axios');
const { getUiMode, setUiMode, sendChoice } = require('../../utils/ui');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MAX_BYTES = Number(process.env.MAX_DL_MB || 50) * 1024 * 1024;

let btch = null; try { btch = require('btch-downloader'); } catch (_) {}
let yts = null; try { yts = require('yt-search'); } catch (_) {}
let alldl = null; try { ({ alldl } = require('rahad-all-downloader-v2')); } catch (_) {}
let ytdl = null; try { ytdl = require('@distube/ytdl-core'); } catch (_) {}

let innertubeClient = null;
async function getInnertube(forceFresh = false) {
    if (innertubeClient && !forceFresh) return innertubeClient;
    const { Innertube } = await import('youtubei.js');
    innertubeClient = await Innertube.create({
        retrieve_player: true,
        generate_session_locally: true
    });
    return innertubeClient;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isYouTubeUrl = (str) => /(?:youtube\.com|youtu\.be|music\.youtube\.com)/i.test(String(str || ''));

function extractVideoId(url) {
    const m = String(url || '').match(/(?:v=|youtu\.be\/|shorts\/|embed\/|live\/)([a-zA-Z0-9_-]{11})/);
    return m ? m[1] : null;
}

function getQuotedText(m) {
    const q = m?.quoted;
    if (!q) return '';
    return [
        q.text,
        q.body,
        q.caption,
        q.message?.imageMessage?.caption,
        q.message?.videoMessage?.caption,
        q.message?.extendedTextMessage?.text,
        q.message?.conversation
    ].filter(Boolean).join(' ').trim();
}

function extractUrl(m, query) {
    const quoted = getQuotedText(m);
    const match = `${query || ''} ${quoted}`.match(/https?:\/\/[^\s)]+/i);
    return match ? match[0] : null;
}

const getChatJid = (m) => m?.chat || m?.key?.remoteJid || m?.raw?.key?.remoteJid;

const react = (sock, m, emoji) => {
    const key = m?.key || m?.raw?.key;
    const jid = getChatJid(m);
    if (key && jid) sock.sendMessage(jid, { react: { text: emoji, key } }).catch(() => {});
};

// Resolves the instant ANY provider succeeds; only rejects if all fail
function firstSuccess(promises) {
    return new Promise((resolve, reject) => {
        let pending = promises.length;
        if (!pending) return reject(new Error('No providers'));
        const errors = [];
        promises.forEach((p, idx) => {
            Promise.resolve(p).then(resolve).catch((err) => {
                errors[idx] = err?.message || String(err);
                if (--pending === 0) reject(new Error(errors.join('; ')));
            });
        });
    });
}

// Detect real audio format from magic bytes so WhatsApp never rejects M4A/WebM/MP3
function detectAudioFormat(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
        return { mime: 'audio/mpeg', ext: 'mp3' };
    }
    if (buffer.slice(4, 8).toString('ascii') === 'ftyp') {
        return { mime: 'audio/mp4', ext: 'm4a' };
    }
    if (buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) {
        return { mime: 'audio/webm', ext: 'webm' };
    }
    if (buffer.slice(0, 4).toString('ascii') === 'OggS') {
        return { mime: 'audio/ogg; codecs=opus', ext: 'ogg' };
    }
    return { mime: 'audio/mpeg', ext: 'mp3' };
}

async function downloadBuffer(url, expectMedia = false, extraHeaders = {}) {
    const res = await axios.get(url, {
        responseType: 'arraybuffer',
        timeout: 45000,
        maxRedirects: 5,
        maxContentLength: MAX_BYTES,
        maxBodyLength: MAX_BYTES,
        headers: { 'User-Agent': UA, ...extraHeaders }
    });
    const mime = String(res.headers['content-type'] || 'application/octet-stream').toLowerCase();
    const buffer = Buffer.from(res.data);

    if (expectMedia && (mime.includes('text/html') || mime.includes('application/json') || buffer.length < 4096)) {
        throw new Error(`Invalid media response (${mime}, ${buffer.length} bytes)`);
    }
    return { buffer, mime };
}

async function fetchThumb(url, sock) {
    if (url) {
        try {
            const cleanUrl = String(url).replace(/\.webp(\?.*)?$/i, '.jpg');
            const res = await axios.get(cleanUrl, {
                responseType: 'arraybuffer',
                timeout: 8000,
                headers: { 'User-Agent': UA }
            });
            const buf = Buffer.from(res.data);
            if (buf.length > 500) return buf;
        } catch (_) {}
    }
    return (await sock?.brand?.getImage().catch(() => null)) || undefined;
}

async function searchYouTube(query) {
    const vid = extractVideoId(query);
    const watchUrl = vid ? `https://www.youtube.com/watch?v=${vid}` : null;

    if (yts) {
        if (vid) {
            try {
                const v = await yts({ videoId: vid });
                if (v?.title) {
                    return {
                        title: v.title,
                        url: watchUrl,
                        duration: v.timestamp || '',
                        author: v.author?.name || '',
                        thumbnail: v.thumbnail || `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`
                    };
                }
            } catch (_) {}
        }
        const res = await yts(query);
        const v = res?.videos?.[0];
        if (v) {
            const foundId = v.videoId || extractVideoId(v.url);
            return {
                title: v.title,
                url: foundId ? `https://www.youtube.com/watch?v=${foundId}` : v.url,
                duration: v.timestamp || '',
                author: v.author?.name || '',
                thumbnail: v.thumbnail || (foundId ? `https://i.ytimg.com/vi/${foundId}/hqdefault.jpg` : '')
            };
        }
    }

    if (vid) {
        return {
            title: 'YouTube Media',
            url: watchUrl,
            duration: '',
            author: '',
            thumbnail: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`
        };
    }

    const { data: html } = await axios.get(`https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`, {
        timeout: 12000,
        headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' }
    });
    const m = html.match(/var ytInitialData\s*=\s*(\{.+?\});<\/script>/);
    if (!m) throw new Error('YouTube search failed');
    const secs = JSON.parse(m[1])?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
    for (const sec of secs) {
        for (const item of (sec?.itemSectionRenderer?.contents || [])) {
            const v = item.videoRenderer;
            if (v?.videoId) {
                return {
                    title: v.title?.runs?.[0]?.text || 'YouTube',
                    url: `https://www.youtube.com/watch?v=${v.videoId}`,
                    duration: v.lengthText?.simpleText || '',
                    author: v.ownerText?.runs?.[0]?.text || '',
                    thumbnail: `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`
                };
            }
        }
    }
    throw new Error('No YouTube results found');
}

// ============================================================================
// YOUTUBE PROVIDERS (Multi-Layer + Automatic Request Resend)
// ============================================================================

// 1. Two-step async conversion cluster (handles VEVO & copyright music videos reliably)
async function downloadViaOceanSaver(ytUrl, isAudio) {
    const formats = isAudio ? ['mp3', 'm4a'] : ['720', '360'];
    const errs = [];

    for (const fmt of formats) {
        try {
            const initUrl = `https://ab.cococococ.com/ajax/download.php?copyright=0&format=${fmt}&url=${encodeURIComponent(ytUrl)}&api=dfcb6d76f2f6a9894gjkege8a4ab232222`;
            const { data: init } = await axios.get(initUrl, {
                timeout: 15000,
                headers: { 'User-Agent': UA, Referer: 'https://loader.to/' }
            });
            if (!init?.id) throw new Error('No job ID');

            const progUrl = `https://p.oceansaver.in/ajax/progress.php?id=${encodeURIComponent(init.id)}`;
            for (let i = 0; i < 18; i++) {
                await sleep(1500);
                const { data: prog } = await axios.get(progUrl, {
                    timeout: 10000,
                    headers: { 'User-Agent': UA, Referer: 'https://loader.to/' }
                });
                if (prog?.download_url && /^https?:\/\//i.test(prog.download_url)) {
                    const { buffer } = await downloadBuffer(prog.download_url, true);
                    return {
                        buffer,
                        title: init.title || init.info?.title,
                        thumbnail: init.info?.image
                    };
                }
                if (prog?.text && /error|fail|unavailable/i.test(prog.text)) {
                    throw new Error(prog.text);
                }
            }
            throw new Error('Conversion timed out');
        } catch (e) {
            errs.push(`oceansaver(${fmt}): ${e.message}`);
        }
    }
    throw new Error(errs.join('; '));
}

// 2. Parallel Proxy REST APIs
async function downloadViaPublicApis(ytUrl, isAudio) {
    const encoded = encodeURIComponent(ytUrl);
    const endpoints = isAudio
        ? [
            `https://api.siputzx.my.id/api/d/ytmp3?url=${encoded}`,
            `https://api.davidcyriltech.my.id/download/ytmp3?url=${encoded}`,
            `https://api.vreden.my.id/api/ytmp3?url=${encoded}`,
            `https://api.giftedtech.web.id/api/download/dlmp3?apikey=gifted&url=${encoded}`,
            `https://api.ryzendesu.vip/api/downloader/ytmp3?url=${encoded}`,
            `https://api.agatz.xyz/api/ytmp3?url=${encoded}`,
            `https://api.bk9.site/download/ytmp3?url=${encoded}`,
            `https://api.dreaded.site/api/ytdl/audio?url=${encoded}`,
            `https://api.ferdev.my.id/downloader/ytmp3?link=${encoded}`
        ]
        : [
            `https://api.siputzx.my.id/api/d/ytmp4?url=${encoded}`,
            `https://api.davidcyriltech.my.id/download/ytmp4?url=${encoded}`,
            `https://api.vreden.my.id/api/ytmp4?url=${encoded}`,
            `https://api.giftedtech.web.id/api/download/dlmp4?apikey=gifted&url=${encoded}`,
            `https://api.ryzendesu.vip/api/downloader/ytmp4?url=${encoded}`,
            `https://api.agatz.xyz/api/ytmp4?url=${encoded}`,
            `https://api.bk9.site/download/ytmp4?url=${encoded}`,
            `https://api.dreaded.site/api/ytdl/video?url=${encoded}`,
            `https://api.ferdev.my.id/downloader/ytmp4?link=${encoded}`
        ];

    const attempts = endpoints.map(async (ep) => {
        const host = new URL(ep).hostname;
        try {
            const { data } = await axios.get(ep, {
                timeout: 16000,
                headers: { 'User-Agent': UA, Accept: 'application/json' }
            });
            const r = data?.result || data?.data || data || {};
            const nested = r?.download || r?.result || {};
            const dlUrl =
                r?.download_url ||
                r?.dl_link ||
                r?.dlink ||
                r?.link ||
                r?.mp3 ||
                r?.mp4 ||
                r?.audio ||
                r?.video ||
                r?.url ||
                nested?.url ||
                nested?.download_url;

            if (!dlUrl || !/^https?:\/\//i.test(dlUrl)) throw new Error('No URL');
            const { buffer } = await downloadBuffer(dlUrl, true);
            return {
                buffer,
                title: r?.title || data?.title,
                thumbnail: r?.thumbnail || r?.thumb || data?.thumbnail
            };
        } catch (e) {
            throw new Error(`${host}: ${e.message}`);
        }
    });

    return firstSuccess(attempts);
}

// 3. Cobalt v10 Nodes (Parallel Race)
async function downloadViaCobalt(ytUrl, isAudio) {
    const cobaltNodes = [
        'https://cobalt-api.kwiatekmiki.com',
        'https://cobalt.api.timelessnesses.me',
        'https://api.cobalt.best'
    ];

    const attempts = cobaltNodes.map(async (base) => {
        const host = new URL(base).hostname;
        try {
            const { data } = await axios.post(
                base,
                {
                    url: ytUrl,
                    downloadMode: isAudio ? 'audio' : 'auto',
                    audioFormat: 'mp3',
                    videoQuality: '720'
                },
                {
                    timeout: 15000,
                    headers: {
                        'User-Agent': UA,
                        Accept: 'application/json',
                        'Content-Type': 'application/json'
                    }
                }
            );
            const dlUrl = data?.url;
            if (!dlUrl || !/^https?:\/\//i.test(dlUrl)) throw new Error(data?.error?.code || 'No Cobalt stream');
            const { buffer } = await downloadBuffer(dlUrl, true);
            return { buffer, title: data?.filename?.replace(/\.\w+$/, '') };
        } catch (e) {
            throw new Error(`${host}: ${e.message}`);
        }
    });

    return firstSuccess(attempts);
}

// 4. Installed npm packages (btch-downloader, rahad-all-downloader-v2, @distube/ytdl-core)
async function downloadViaPackages(ytUrl, isAudio) {
    const errs = [];

    if (btch) {
        const methods = isAudio ? ['ytmp3', 'youtube'] : ['ytmp4', 'youtube'];
        for (const fnName of methods) {
            if (typeof btch[fnName] !== 'function') continue;
            try {
                const r = await btch[fnName](ytUrl);
                const dlUrl = isAudio
                    ? (r?.mp3 || r?.audio || r?.result?.mp3 || r?.data?.mp3 || r?.url)
                    : (r?.mp4 || r?.video || r?.result?.mp4 || r?.data?.mp4 || r?.url);
                if (!dlUrl || !/^https?:\/\//i.test(dlUrl)) throw new Error(`No link from btch.${fnName}`);
                const { buffer } = await downloadBuffer(dlUrl, true);
                return { buffer, title: r?.title, thumbnail: r?.thumb || r?.thumbnail };
            } catch (e) {
                errs.push(`btch.${fnName}: ${e.message}`);
            }
        }
    }

    if (alldl) {
        try {
            const res = await alldl(ytUrl, { quality: isAudio ? 'audio' : 'high', retries: 1 });
            const d = res?.data || res || {};
            const dlUrl = isAudio ? (d.audioUrl || d.music || d.url) : (d.videoUrl || d.hd || d.sd || d.url);
            if (!dlUrl || !/^https?:\/\//i.test(dlUrl)) throw new Error('No link from alldl');
            const { buffer } = await downloadBuffer(dlUrl, true);
            return { buffer, title: d.title, thumbnail: d.thumbnail };
        } catch (e) {
            errs.push(`alldl: ${e.message}`);
        }
    }

    if (ytdl) {
        try {
            const info = await ytdl.getInfo(ytUrl);
            const format = ytdl.chooseFormat(info.formats, {
                quality: isAudio ? 'highestaudio' : 'highest',
                filter: isAudio ? 'audioonly' : 'audioandvideo'
            });
            if (!format?.url) throw new Error('No ytdl format');
            const { buffer } = await downloadBuffer(format.url, true);
            return {
                buffer,
                title: info.videoDetails?.title,
                thumbnail: info.videoDetails?.thumbnails?.pop()?.url
            };
        } catch (e) {
            errs.push(`ytdl: ${e.message}`);
        }
    }

    throw new Error(errs.join('; ') || 'No package match');
}

// 5. Invidious & Piped APIs (Parallel Race)
async function downloadViaInvidiousAndPiped(videoId, isAudio) {
    const invidious = ['https://inv.nadeko.net', 'https://invidious.nerdvpn.de', 'https://yt.artemislena.eu'];
    const piped = ['https://api.piped.private.coffee', 'https://pipedapi.adminforge.de'];

    const invAttempts = invidious.map(async (base) => {
        const host = new URL(base).hostname;
        try {
            const { data } = await axios.get(`${base}/api/v1/videos/${videoId}`, {
                timeout: 12000,
                headers: { 'User-Agent': UA }
            });
            const pool = isAudio
                ? (data?.adaptiveFormats || []).filter((f) => String(f.type || '').startsWith('audio/'))
                    .sort((a, b) => Number(b.bitrate || 0) - Number(a.bitrate || 0))
                : (data?.formatStreams || []).filter((f) => String(f.container || '').includes('mp4'));

            const pick = pool[0];
            if (!pick?.url) throw new Error('No stream');
            const { buffer } = await downloadBuffer(pick.url, true);
            return { buffer, title: data.title, thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` };
        } catch (e) {
            throw new Error(`${host}: ${e.message}`);
        }
    });

    const pipedAttempts = piped.map(async (base) => {
        const host = new URL(base).hostname;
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
            throw new Error(`${host}: ${e.message}`);
        }
    });

    return firstSuccess([...invAttempts, ...pipedAttempts]);
}

// 6. youtubei.js Fresh-Session Multi-Client Extractor
async function downloadViaInnertube(videoId, isAudio, forceFresh = false) {
    let yt = await getInnertube(forceFresh);
    const clients = ['TV_EMBEDDED', 'ANDROID_VR', 'WEB_EMBEDDED', 'MWEB', 'IOS'];
    const errs = [];

    for (let i = 0; i < clients.length; i++) {
        const client = clients[i];
        try {
            if (i === 2) yt = await getInnertube(true);
            const info = await yt.getBasicInfo(videoId, { client });
            const status = info.playability_status?.status;
            if (status && status !== 'OK') {
                throw new Error(`${status}: ${info.playability_status?.reason || 'blocked'}`);
            }

            try {
                const stream = await yt.download(videoId, {
                    type: isAudio ? 'audio' : 'video+audio',
                    quality: 'best',
                    format: 'any',
                    client
                });
                const chunks = [];
                let total = 0;
                for await (const chunk of stream) {
                    total += chunk.length;
                    if (total > MAX_BYTES) throw new Error('File exceeds MAX_DL_MB');
                    chunks.push(chunk);
                }
                const buffer = Buffer.concat(chunks);
                if (buffer.length > 4096) {
                    return {
                        buffer,
                        title: info.basic_info?.title || 'YouTube Media',
                        thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`
                    };
                }
                throw new Error('Empty stream');
            } catch (_) {
                const format = info.chooseFormat({
                    type: isAudio ? 'audio' : 'video+audio',
                    quality: 'best',
                    format: 'any'
                });
                const dlUrl = format?.decipher(yt.session.player);
                if (!dlUrl) throw new Error('No stream URL');
                const { buffer } = await downloadBuffer(dlUrl, true, {
                    Referer: 'https://www.youtube.com/',
                    Origin: 'https://www.youtube.com'
                });
                return {
                    buffer,
                    title: info.basic_info?.title || 'YouTube Media',
                    thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`
                };
            }
        } catch (e) {
            innertubeClient = null;
            errs.push(`${client}: ${e.message}`);
        }
    }
    throw new Error(errs.join('; '));
}

// Single extraction wave
async function runYouTubeWave(canonicalUrl, videoId, isAudio, waveNum) {
    const errors = [];

    // Wave 1 races OceanSaver + Proxy APIs + Cobalt simultaneously for fastest hit
    try {
        return await firstSuccess([
            downloadViaOceanSaver(canonicalUrl, isAudio),
            downloadViaPublicApis(canonicalUrl, isAudio),
            downloadViaCobalt(canonicalUrl, isAudio)
        ]);
    } catch (e) {
        errors.push(`wave${waveNum}-apis: ${e.message}`);
    }

    try { return await downloadViaPackages(canonicalUrl, isAudio); } catch (e) { errors.push(`pkgs: ${e.message}`); }
    try { return await downloadViaInvidiousAndPiped(videoId, isAudio); } catch (e) { errors.push(`inv/piped: ${e.message}`); }
    try { return await downloadViaInnertube(videoId, isAudio, waveNum > 1); } catch (e) { errors.push(`innertube: ${e.message}`); }

    throw new Error(errors.join(' | '));
}

// Automatic 2-wave request resend engine
async function downloadYouTubeMedia(ytUrl, isAudio) {
    const videoId = extractVideoId(ytUrl);
    if (!videoId) throw new Error('Invalid YouTube URL');
    const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;

    let lastErr;
    for (let wave = 1; wave <= 2; wave++) {
        try {
            return await runYouTubeWave(canonicalUrl, videoId, isAudio, wave);
        } catch (e) {
            lastErr = e;
            if (wave < 2) {
                innertubeClient = null;
                await sleep(1500);
            }
        }
    }

    console.error('[YT DL FAILOVER]:', lastErr?.message);
    throw new Error('All YouTube providers failed right now. Reply `.resend` to the card to retry.');
}

async function deliverYouTube(sock, m, mode, meta) {
    const botName = process.env.BOT_NAME || 'TECHBROS-MD ❄️';
    const isAudio = mode === 'audio' || mode === 'audiodoc';
    const isDoc = mode === 'audiodoc' || mode === 'videodoc';
    const chatJid = getChatJid(m);
    const quoted = m?.raw || m;
    react(sock, m, '⏳');

    try {
        const [dl, thumb] = await Promise.all([
            downloadYouTubeMedia(meta.url, isAudio),
            fetchThumb(meta.thumbnail, sock)
        ]);

        const finalThumb = thumb || await fetchThumb(dl.thumbnail, sock);
        const title = (meta.title && meta.title !== 'YouTube' && meta.title !== 'YouTube Media')
            ? meta.title
            : (dl.title || 'Media');
        const safeName = title.replace(/[^\w\s-]/g, '').trim().slice(0, 50) || 'techbros_media';
        const info = [meta.author, meta.duration].filter(Boolean).join(' • ') || botName;
        const audioFmt = isAudio ? detectAudioFormat(dl.buffer) : null;

        if (isDoc) {
            await sock.sendMessage(chatJid, {
                document: dl.buffer,
                mimetype: isAudio ? audioFmt.mime : 'video/mp4',
                fileName: `${safeName}.${isAudio ? audioFmt.ext : 'mp4'}`,
                ...(Buffer.isBuffer(finalThumb) ? { jpegThumbnail: finalThumb } : {}),
                caption: `📁 *${title}*\n_${info}_`
            }, quoted ? { quoted } : {});
        } else if (isAudio) {
            await sock.sendMessage(chatJid, {
                audio: dl.buffer,
                mimetype: audioFmt.mime,
                fileName: `${safeName}.${audioFmt.ext}`,
                contextInfo: {
                    externalAdReply: {
                        title: title.slice(0, 60),
                        body: info.slice(0, 80),
                        mediaType: 1,
                        renderLargerThumbnail: true,
                        ...(Buffer.isBuffer(finalThumb) ? { thumbnail: finalThumb } : {}),
                        sourceUrl: meta.url
                    }
                }
            }, quoted ? { quoted } : {});
        } else {
            await sock.sendMessage(chatJid, {
                video: dl.buffer,
                mimetype: 'video/mp4',
                caption: `🎬 *${title}*\n_${info}_`
            }, quoted ? { quoted } : {});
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
            }
        } catch (e) {
            errors.push(`btch: ${e.message}`);
        }
    }

    throw new Error(errors.length ? errors.join(' | ') : 'No downloader matched this URL');
}

async function deliverUniversal(sock, m, url, isAudio = false) {
    const botName = process.env.BOT_NAME || 'TECHBROS-MD ❄️';
    const chatJid = getChatJid(m);
    const quoted = m?.raw || m;
    react(sock, m, '⏳');

    const resolved = await resolveUniversalMedia(url, isAudio);
    const title = String(resolved.title || 'Media').slice(0, 140);
    const safeName = title.replace(/[^\w\s-]/g, '').slice(0, 50) || 'techbros_media';

    for (let i = 0; i < resolved.items.length; i++) {
        const { buffer, mime } = await downloadBuffer(resolved.items[i], true);
        const cap = i === 0 ? `📥 *${resolved.source}*\n${title}\n_${botName}_` : '';

        if (isAudio || mime.includes('audio')) {
            const fmt = detectAudioFormat(buffer);
            await sock.sendMessage(chatJid, {
                audio: buffer,
                mimetype: fmt.mime,
                fileName: `${safeName}.${fmt.ext}`
            }, { quoted });
        } else if (mime.includes('image')) {
            await sock.sendMessage(chatJid, { image: buffer, caption: cap }, { quoted });
        } else {
            await sock.sendMessage(chatJid, { video: buffer, mimetype: 'video/mp4', caption: cap }, { quoted });
        }
    }
    react(sock, m, '✅');
}

module.exports = {
    name: 'download',
    aliases: [
        'dl', 'alldl', 'media',
        'play', 'song', 'video', 'ytmp3', 'ytmp4', 'audiodoc', 'videodoc', 'dlpick', 'resend', 'retry',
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
        const chatJid = getChatJid(m);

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
            const meta = await searchYouTube(url).catch(() => ({ url, title: 'YouTube' }));
            return deliverYouTube(sock, m, mode, meta);
        }

        const extractedUrl = extractUrl(m, query);
        const targetInput = extractedUrl || query;

        // --- MANUAL RESEND ANYTIME (.resend / .retry [1-4|audio|video|audiodoc|videodoc]) ---
        if (['resend', 'retry'].includes(cmd)) {
            if (!extractedUrl) {
                return m.reply(`❌ Reply to any YouTube card or pass a link with \`${prefix}resend\`.`);
            }
            const opt = (args[0] || '').toLowerCase();
            const modeMap = {
                '1': 'audio', audio: 'audio', mp3: 'audio',
                '2': 'audiodoc', audiodoc: 'audiodoc',
                '3': 'video', video: 'video', mp4: 'video',
                '4': 'videodoc', videodoc: 'videodoc'
            };
            const mode = modeMap[opt] || 'audio';

            if (isYouTubeUrl(extractedUrl)) {
                const meta = await searchYouTube(extractedUrl);
                return deliverYouTube(sock, m, mode, meta);
            }
            return deliverUniversal(sock, m, extractedUrl, mode === 'audio' || mode === 'audiodoc');
        }

        if (!targetInput) {
            return m.reply(
                `📥 *${botName} Universal Downloader*\n` +
                `• \`${prefix}dl <any link>\` — Auto-detect (TT, IG, FB, X, YT, Pin, etc.)\n` +
                `• \`${prefix}dl mp3 <link>\` — Audio only\n` +
                `• \`${prefix}play <song>\` — YouTube Picker (Audio/Video/Doc)\n` +
                `• \`${prefix}audiodoc <song>\` | \`${prefix}videodoc <title>\`\n` +
                `• \`${prefix}resend [1-4]\` — Resend any card anytime\n` +
                `• \`${prefix}tt\` | \`${prefix}ig\` | \`${prefix}fb\` | \`${prefix}x\` | \`${prefix}pin\` | \`${prefix}gitclone\`\n` +
                `• \`${prefix}uimode button|number\` (Now: *${getUiMode()}*)`
            );
        }

        try {
            // --- INTERACTIVE PICKER (.play / .song / .video) ---
            if (['play', 'song', 'video'].includes(cmd)) {
                react(sock, m, '🔎');
                const meta = await searchYouTube(targetInput);
                const thumb = await fetchThumb(meta.thumbnail, sock);

                try {
                    return await sendChoice(sock, m, {
                        title: meta.title,
                        body: [
                            meta.author && `👤 *Channel:* ${meta.author}`,
                            meta.duration && `⏱️ *Duration:* ${meta.duration}`,
                            `🔗 ${meta.url}`
                        ].filter(Boolean).join('\n'),
                        footer: botName,
                        image: thumb,
                        choices: [
                            { label: '🎵 Audio (MP3)', id: `${prefix}dlpick audio ${meta.url}`, onSelect: (r) => deliverYouTube(sock, r, 'audio', meta) },
                            { label: '📁 Audio Document', id: `${prefix}dlpick audiodoc ${meta.url}`, onSelect: (r) => deliverYouTube(sock, r, 'audiodoc', meta) },
                            { label: '🎬 Video (MP4)', id: `${prefix}dlpick video ${meta.url}`, onSelect: (r) => deliverYouTube(sock, r, 'video', meta) },
                            { label: '📦 Video Document', id: `${prefix}dlpick videodoc ${meta.url}`, onSelect: (r) => deliverYouTube(sock, r, 'videodoc', meta) }
                        ]
                    });
                } catch (_) {
                    return deliverYouTube(sock, m, cmd === 'video' ? 'video' : 'audio', meta);
                }
            }

            // --- DIRECT ONE-SHOT YT SHORTCUTS ---
            if (['ytmp3', 'ytmp4', 'audiodoc', 'videodoc'].includes(cmd)) {
                const meta = await searchYouTube(targetInput);
                const modeMap = { ytmp3: 'audio', ytmp4: 'video', audiodoc: 'audiodoc', videodoc: 'videodoc' };
                return deliverYouTube(sock, m, modeMap[cmd], meta);
            }

            // --- GITHUB REPO CLONE ---
            if (['gitclone', 'git'].includes(cmd)) {
                const match = targetInput.match(/github\.com\/([^/\s]+)\/([^/\s#?]+)/i);
                if (!match) return m.reply('❌ Send a valid GitHub repo URL.');
                react(sock, m, '⏳');
                const [, owner, rawRepo] = match;
                const repo = rawRepo.replace(/\.git$/i, '');
                const headers = { 'User-Agent': UA, ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}) };
                const { data: meta } = await axios.get(`https://api.github.com/repos/${owner}/${repo}`, { headers, timeout: 15000 });
                const { buffer } = await downloadBuffer(`https://api.github.com/repos/${owner}/${repo}/zipball/${meta.default_branch || ''}`);
                await sock.sendMessage(chatJid, {
                    document: buffer,
                    mimetype: 'application/zip',
                    fileName: `${repo}-${meta.default_branch || 'main'}.zip`,
                    caption: `📦 *${meta.full_name}*\n⭐ ${meta.stargazers_count} | 🍴 ${meta.forks_count}\n_${botName}_`
                }, { quoted: m.raw || m });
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
                    await sock.sendMessage(chatJid, {
                        video: buffer,
                        mimetype: 'video/mp4',
                        caption: `🎵 *TikTok*\n${d.author?.nickname ? `👤 ${d.author.nickname}\n` : ''}${(d.title || '').slice(0, 180)}\n_${botName}_`
                    }, { quoted: m.raw || m });
                    return react(sock, m, '✅');
                } catch (_) {
                    return deliverUniversal(sock, m, extractedUrl, false);
                }
            }

            // --- UNIVERSAL HANDLER (.dl, .fb, .ig, .x, .pin, .threads, .reddit, .download) ---
            if (!extractedUrl) return m.reply('❌ Send or reply to a valid link.');
            const isAudio = args.some((a) => ['mp3', 'audio', '-a'].includes(a.toLowerCase()));

            if (isYouTubeUrl(extractedUrl)) {
                const meta = await searchYouTube(extractedUrl);
                return deliverYouTube(sock, m, isAudio ? 'audio' : 'video', meta);
            }

            return deliverUniversal(sock, m, extractedUrl, isAudio);
        } catch (err) {
            react(sock, m, '❌');
            console.error(`[DL ${cmd} ERROR]:`, err.message);
            await m.reply(`❌ Download failed: ${err.message.split('\n')[0]}`);
        }
    }
};
