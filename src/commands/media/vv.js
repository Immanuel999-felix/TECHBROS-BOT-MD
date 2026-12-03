const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
const db = require('../../database');
const { attachVvCache, getCachedVv, resolveRealSender } = require('../../utils/vvCache');

let toPnJid = (j) => (j ? j.replace(/:\d+@/, '@') : j);
try { ({ toPnJid } = require('../../utils/jid')); } catch (_) {}

function unwrapMessage(msg) {
    let m = msg;
    while (m) {
        if (m.deviceSentMessage?.message) m = m.deviceSentMessage.message;
        else if (m.ephemeralMessage?.message) m = m.ephemeralMessage.message;
        else if (m.viewOnceMessage?.message) m = m.viewOnceMessage.message;
        else if (m.viewOnceMessageV2?.message) m = m.viewOnceMessageV2.message;
        else if (m.viewOnceMessageV2Extension?.message) m = m.viewOnceMessageV2Extension.message;
        else break;
    }
    return m;
}

function findContextInfo(msg, depth = 0) {
    if (!msg || typeof msg !== 'object' || depth > 6) return null;
    if (msg.contextInfo?.quotedMessage || msg.contextInfo?.stanzaId) return msg.contextInfo;
    for (const k of Object.keys(msg)) {
        if (k === 'quotedMessage') continue;
        const hit = findContextInfo(msg[k], depth + 1);
        if (hit) return hit;
    }
    return null;
}

function extractFromQuoted(quotedMsg) {
    const vo = unwrapMessage(quotedMsg);
    if (!vo) return null;
    if (vo.imageMessage) return { type: 'imageMessage', dlType: 'image', media: vo.imageMessage };
    if (vo.videoMessage) return { type: 'videoMessage', dlType: 'video', media: vo.videoMessage };
    if (vo.audioMessage) return { type: 'audioMessage', dlType: 'audio', media: vo.audioMessage };
    return null;
}

function isOwnerUser(sock, m) {
    const msgKey = m.raw?.key || m.key;
    if (m.isOwner || m.fromMe || msgKey?.fromMe) return true;

    const senderNum = String(toPnJid(m.sender || msgKey?.participant || msgKey?.remoteJid || ''))
        .split(':')[0]
        .split('@')[0]
        .replace(/\D/g, '');

    if (!senderNum) return false;

    const botNum = String(toPnJid(sock.user?.id || ''))
        .split(':')[0]
        .split('@')[0]
        .replace(/\D/g, '');

    const envOwners = [
        process.env.OWNERS || '',
        process.env.OWNER_NUMBER || '',
        process.env.PAIRING_NUMBER || '',
        botNum
    ]
        .join(',')
        .split(',')
        .map((n) => n.replace(/\D/g, ''))
        .filter(Boolean);

    return envOwners.includes(senderNum);
}

function resolveJid(val, botDm, currentChat) {
    const v = String(val || '').trim().toLowerCase();
    if (v === 'chat') return currentChat;
    if (v === 'dm' || v === 'pm' || v === 'me') return botDm;
    if (v.includes('@')) return val.trim();
    if (/^[0-9]+$/.test(v)) return `${v}@s.whatsapp.net`;
    return botDm;
}

async function formatChatLabel(sock, m, msgKey, botDm) {
    if (m.isGroup) return m.chat;

    const cleanChat = String(m.chat || '').split(':')[0].split('@')[0];
    const cleanBotLid = String(sock.user?.lid || '').split(':')[0].split('@')[0];
    if (cleanChat && cleanBotLid && cleanChat === cleanBotLid) {
        return `@${String(botDm).split('@')[0]}`;
    }

    const info = await resolveRealSender(sock, m.chat, msgKey?.remoteJidAlt, m.pushName);
    return info.label;
}

async function sendVvLog(sock, botDm, text) {
    console.error(`[VV LOG] ${text}`);
    const logRoute = String(await db.getSetting('vvLog', 'dm')).trim();
    if (logRoute.toLowerCase() === 'off') return;

    const logJid = resolveJid(logRoute, botDm, botDm);
    if (logJid) {
        await sock.sendMessage(logJid, { text: `⚠️ *[VV LOG]*\n${text}` }).catch(() => {});
    }
}

module.exports = {
    name: 'vv',
    aliases: ['bb', 'q', 'vv2', 'vvdm', 'pv', 'viewonce', 'reveal', 'retrieve', 'retrive'],
    description: 'Owner-only View-Once revealer with built-in routing & private error logs',

    async execute(sock, m, args = []) {
        if (!isOwnerUser(sock, m)) return;

        attachVvCache(sock);

        const botDm = toPnJid(sock.user?.id) || toPnJid(m.sender);
        const msgKey = m.raw?.key || m.key;

        // --- BUILT-IN SETTINGS: .vv set ... ---
        if ((args[0] || '').toLowerCase() === 'set') {
            const key = (args[1] || '').toLowerCase();
            const val = (args[2] || '').toLowerCase();

            if (!key || key === 'status') {
                const route = await db.getSetting('vvRoute', 'dm');
                const mode = await db.getSetting('vvMode', 'stealth');
                const log = await db.getSetting('vvLog', 'dm');
                return m.reply(
                    `🔓 *VV Settings*\n` +
                    `• Route: \`${route}\`\n` +
                    `• Mode: \`${mode}\`\n` +
                    `• Error Log: \`${log}\`\n\n` +
                    `*Usage:*\n` +
                    `• \`.vv set route dm|chat|here|234...\`\n` +
                    `• \`.vv set mode stealth|normal\`\n` +
                    `• \`.vv set log dm|here|off|234...\``
                );
            }

            if (key === 'route') {
                if (!val) return m.reply('❌ Use: `.vv set route dm|chat|here|234...`');
                const target = val === 'here' ? m.chat : val;
                await db.setSetting('vvRoute', target);
                return m.reply(`✅ *VV Route:* \`${target}\``);
            }

            if (key === 'mode') {
                if (!['stealth', 'normal'].includes(val)) return m.reply('❌ Use: `.vv set mode stealth` or `.vv set mode normal`');
                await db.setSetting('vvMode', val);
                return m.reply(`✅ *VV Mode:* \`${val}\``);
            }

            if (key === 'log') {
                if (!val) return m.reply('❌ Use: `.vv set log dm|here|off|234...`');
                const target = val === 'here' ? m.chat : val;
                await db.setSetting('vvLog', target);
                return m.reply(`✅ *VV Error Log:* \`${target}\``);
            }

            return m.reply('❌ Unknown setting. Use `.vv set` to view options.');
        }

        // --- REVEAL LOGIC ---
        const prefix = process.env.PREFIX || '.';
        const usedCmd = ((m.body || m.text || '').trim().split(/\s+/)[0] || '').slice(prefix.length).toLowerCase();
        const savedMode = String(await db.getSetting('vvMode', 'stealth')).toLowerCase();
        const isStealth = savedMode === 'stealth' || ['bb', 'q', 'vv2', 'vvdm', 'pv'].includes(usedCmd);

        if (isStealth && msgKey) {
            await sock.sendMessage(m.chat, { delete: msgKey }).catch(() => {});
        }

        const chatLabel = await formatChatLabel(sock, m, msgKey, botDm);

        const ctx = findContextInfo(unwrapMessage(m.raw?.message || m.message));
        const stanzaId = ctx?.stanzaId || m.quoted?.id || m.quoted?.key?.id;
        const quotedMsg = ctx?.quotedMessage;

        const cached = getCachedVv(stanzaId);
        const extracted = extractFromQuoted(quotedMsg);

        const target =
            (cached?.media?.mediaKey && (cached.media.url || cached.media.directPath)) ? cached :
            (extracted?.media?.mediaKey && (extracted.media.url || extracted.media.directPath)) ? extracted :
            (cached?.media?.mediaKey ? cached : null) ||
            (extracted?.media?.mediaKey ? extracted : null) ||
            cached ||
            extracted;

        if (!target || !target.media) {
            return sendVvLog(sock, botDm, `No View-Once found in quoted message (Chat: ${chatLabel})`);
        }

        if (!target.media.mediaKey) {
            return sendVvLog(
                sock,
                botDm,
                `Failed in ${chatLabel}\nReason: Missing mediaKey (old message sent before re-linking, or session not linked with Android Chrome).`
            );
        }

        const defaultRoute = await db.getSetting('vvRoute', 'dm');
        const routeIntent = args[0] ? args[0].toLowerCase() : String(defaultRoute || 'dm').toLowerCase();
        const targetJid = resolveJid(routeIntent, botDm, m.chat);
        const isOriginalChat = toPnJid(targetJid) === toPnJid(m.chat);
        const quoteOpt = isOriginalChat && !isStealth ? { quoted: m.raw || m } : {};

        const rawSender = cached?.sender || ctx?.participant || m.quoted?.sender || m.chat;
        const altSender = cached?.senderPn || msgKey?.remoteJidAlt || '';
        const senderInfo = await resolveRealSender(sock, rawSender, altSender, cached?.pushName);

        const origText = target.media?.caption || m.quoted?.text || '';
        const caption =
            `${origText ? `${origText}\n\n` : ''}🔓 *View-Once Revealed*\n👤 *From:* ${senderInfo.label}`;

        try {
            const stream = await downloadContentFromMessage(target.media, target.dlType);
            const chunks = [];
            for await (const chunk of stream) chunks.push(chunk);
            const buffer = Buffer.concat(chunks);

            if (!buffer.length) throw new Error('Downloaded media is empty.');

            if (target.type === 'imageMessage') {
                await sock.sendMessage(
                    targetJid,
                    { image: buffer, caption, mentions: senderInfo.mentions, viewOnce: false },
                    quoteOpt
                );
            } else if (target.type === 'videoMessage') {
                await sock.sendMessage(
                    targetJid,
                    { video: buffer, caption, mentions: senderInfo.mentions, viewOnce: false },
                    quoteOpt
                );
            } else if (target.type === 'audioMessage') {
                if (!isOriginalChat) {
                    await sock.sendMessage(targetJid, { text: caption, mentions: senderInfo.mentions });
                }
                await sock.sendMessage(
                    targetJid,
                    {
                        audio: buffer,
                        mimetype: target.media?.mimetype || 'audio/ogg; codecs=opus',
                        ptt: true,
                        viewOnce: false
                    },
                    quoteOpt
                );
            }

            if (isOriginalChat && !isStealth) {
                if (m.react) await m.react('✅').catch(() => {});
                else if (msgKey) await sock.sendMessage(m.chat, { react: { text: '✅', key: msgKey } }).catch(() => {});
            }
        } catch (err) {
            const msg = String(err.message || err);
            const reason = (msg.includes('No valid media URL') || msg.includes('directPath') || msg.includes('mediaKey'))
                ? 'Media expired or missing mediaKey (re-link with Android Chrome profile).'
                : msg.split('\n')[0];

            await sendVvLog(sock, botDm, `Failed in ${chatLabel}\nReason: ${reason}`);
        }
    }
};
