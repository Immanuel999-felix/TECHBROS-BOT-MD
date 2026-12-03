const fs = require('fs');
const path = require('path');
const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
const db = require('../database');

let toPnJid = (j) => (j ? j.replace(/:\d+@/, '@') : j);
try { ({ toPnJid } = require('./jid')); } catch (_) {}

let getStoredMessage = null;
try { ({ getStoredMessage } = require('../handlers/antidelete.handler')); } catch (_) {}

const CACHE_FILE = path.join(process.cwd(), 'database', 'vv_cache.json');
const MAX_CACHE = 300;
const vvCache = new Map();

function saveDisk() {
    try {
        const dir = path.dirname(CACHE_FILE);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const json = JSON.stringify([...vvCache.entries()], (_, v) => {
            if (v && v.type === 'Buffer' && Array.isArray(v.data)) return { __b64: Buffer.from(v.data).toString('base64') };
            if (v instanceof Uint8Array) return { __b64: Buffer.from(v).toString('base64') };
            return v;
        });
        fs.writeFileSync(CACHE_FILE, json);
    } catch (_) {}
}

function loadDisk() {
    try {
        if (!fs.existsSync(CACHE_FILE)) return;
        const entries = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'), (_, v) =>
            v && typeof v === 'object' && typeof v.__b64 === 'string' ? Buffer.from(v.__b64, 'base64') : v
        );
        for (const [k, val] of entries) {
            // Keep previously saved view-once items (or legacy entries that have viewOnce flag)
            if (val?.isViewOnce || val?.media?.viewOnce) {
                vvCache.set(k, val);
            }
        }
    } catch (_) {}
}

function unwrapMedia(obj, depth = 0, requireUrl = false, isVo = false) {
    if (!obj || typeof obj !== 'object' || depth > 7) return null;

    const types = [
        ['imageMessage', 'image'],
        ['videoMessage', 'video'],
        ['audioMessage', 'audio']
    ];

    for (const [key, dlType] of types) {
        const m = obj[key];
        if (m && (!requireUrl || m.url || m.directPath)) {
            return { type: key, dlType, media: m, isViewOnce: isVo || Boolean(m.viewOnce) };
        }
    }

    for (const key of Object.keys(obj)) {
        if (key === 'contextInfo' || key === 'quotedMessage') continue;
        const voFlag = isVo || key.toLowerCase().includes('viewonce');
        const found = unwrapMedia(obj[key], depth + 1, requireUrl, voFlag);
        if (found) return found;
    }
    return null;
}

async function resolveRealSender(sock, rawJid, altJid, pushName) {
    const candidates = [altJid, rawJid].filter(Boolean);
    for (const c of candidates) {
        const mapped = toPnJid(c);
        if (mapped && mapped.endsWith('@s.whatsapp.net')) {
            return { jid: mapped, label: `@${mapped.split('@')[0].split(':')[0]}`, mentions: [mapped] };
        }
    }

    if (rawJid && rawJid.endsWith('@lid') && sock?.signalRepository?.lidMapping?.getPNForLID) {
        try {
            const pn = await sock.signalRepository.lidMapping.getPNForLID(rawJid);
            if (pn) {
                const cleanPn = pn.includes('@') ? pn.replace(/:\d+@/, '@') : `${pn.replace(/\D/g, '')}@s.whatsapp.net`;
                return { jid: cleanPn, label: `@${cleanPn.split('@')[0]}`, mentions: [cleanPn] };
            }
        } catch (_) {}
    }

    return { jid: rawJid || '', label: pushName || 'Unknown', mentions: [] };
}

async function vaultToOwner(sock, msg, found) {
    try {
        const enabled = await db.getSetting('autoViewOnce', 'off');
        if (String(enabled).toLowerCase() !== 'on') return;
        if (msg.key?.fromMe) return;

        const ownerJid = toPnJid(sock.user?.id);
        if (!ownerJid) return;

        const stream = await downloadContentFromMessage(found.media, found.dlType);
        const chunks = [];
        for await (const chunk of stream) chunks.push(chunk);
        const buffer = Buffer.concat(chunks);
        if (!buffer.length) return;

        const rawSender = msg.key.participant || msg.key.remoteJid;
        const altSender = msg.key.participantAlt || msg.key.remoteJidAlt || '';
        const senderInfo = await resolveRealSender(sock, rawSender, altSender, msg.pushName);

        const origCap = found.media?.caption ? `${found.media.caption}\n\n` : '';
        const caption = `${origCap}👁️ *Auto View-Once Vaulted*\n👤 *From:* ${senderInfo.label}`;

        if (found.type === 'imageMessage') {
            await sock.sendMessage(ownerJid, { image: buffer, caption, mentions: senderInfo.mentions, viewOnce: false });
        } else if (found.type === 'videoMessage') {
            await sock.sendMessage(ownerJid, { video: buffer, caption, mentions: senderInfo.mentions, viewOnce: false });
        } else if (found.type === 'audioMessage') {
            await sock.sendMessage(ownerJid, { text: caption, mentions: senderInfo.mentions });
            await sock.sendMessage(ownerJid, {
                audio: buffer,
                mimetype: found.media?.mimetype || 'audio/ogg; codecs=opus',
                ptt: true,
                viewOnce: false
            });
        }
        console.log(`👁️ [AVO] Vaulted ${found.dlType} from ${senderInfo.label} to DM.`);
    } catch (err) {
        console.error('[AVO ERROR]', err.message || err);
    }
}

function attachVvCache(sock) {
    if (!sock || sock._tbVvCached) return;
    sock._tbVvCached = true;
    loadDisk();
    console.log(`🔒 [VV-CACHE] Armed (${vvCache.size} view-once cached).`);

    sock.ev.on('messages.upsert', ({ messages }) => {
        let changed = false;
        for (const msg of (messages || [])) {
            if (!msg?.message || !msg.key?.id) continue;
            if (msg.key.remoteJid === 'status@broadcast') continue;

            const found = unwrapMedia(msg.message, 0, true);
            if (!found || !found.isViewOnce) continue;

            vvCache.set(msg.key.id, {
                type: found.type,
                dlType: found.dlType,
                media: found.media,
                isViewOnce: true,
                sender: msg.key.participant || msg.key.remoteJid,
                senderPn: msg.key.participantAlt || msg.key.remoteJidAlt || '',
                pushName: msg.pushName || ''
            });
            if (vvCache.size > MAX_CACHE) vvCache.delete(vvCache.keys().next().value);
            changed = true;
            console.log(`🔒 [VV-CACHE] Captured ${found.dlType} [VIEW-ONCE] (${msg.key.id})`);

            vaultToOwner(sock, msg, found);
        }
        if (changed) saveDisk();
    });
}

function getCachedVv(id) {
    if (!id) return null;
    const hit = vvCache.get(id);
    if (hit) return hit;

    // Fallback: check Anti-Delete store in case the message is still stored there
    if (typeof getStoredMessage === 'function') {
        try {
            const stored = getStoredMessage(id);
            if (stored && typeof stored.then !== 'function' && stored.message) {
                const found = unwrapMedia(stored.message, 0, true);
                if (found && found.media?.mediaKey) {
                    return {
                        type: found.type,
                        dlType: found.dlType,
                        media: found.media,
                        isViewOnce: found.isViewOnce,
                        sender: stored.key?.participant || stored.key?.remoteJid || '',
                        senderPn: stored.key?.participantAlt || stored.key?.remoteJidAlt || '',
                        pushName: stored.pushName || ''
                    };
                }
            }
        } catch (_) {}
    }

    return null;
}

module.exports = { attachVvCache, getCachedVv, unwrapMedia, resolveRealSender };
