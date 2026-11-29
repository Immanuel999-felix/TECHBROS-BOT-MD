const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
const db = require('../../database');
const { attachVvCache, getCachedVv } = require('../../utils/vvCache');

let toPnJid = (j) => (j ? j.replace(/:\d+@/, '@') : j);
try { ({ toPnJid } = require('../../utils/jid')); } catch (_) {}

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
    if (!quotedMsg) return null;

    const vo =
        quotedMsg.viewOnceMessage?.message ||
        quotedMsg.viewOnceMessageV2?.message ||
        quotedMsg.viewOnceMessageV2Extension?.message ||
        quotedMsg.ephemeralMessage?.message ||
        quotedMsg;

    if (vo.imageMessage) return { type: 'imageMessage', dlType: 'image', media: vo.imageMessage };
    if (vo.videoMessage) return { type: 'videoMessage', dlType: 'video', media: vo.videoMessage };
    if (vo.audioMessage) return { type: 'audioMessage', dlType: 'audio', media: vo.audioMessage };
    return null;
}

module.exports = {
    name: 'vv',
    aliases: ['viewonce', 'reveal', 'retrieve', 'retrive'],
    description: 'Reveal a View-Once file completely silently',

    async execute(sock, m, args) {
        attachVvCache(sock);

        const ctx = findContextInfo(m.raw?.message || m.message);
        const stanzaId = ctx?.stanzaId || m.quoted?.id || m.quoted?.key?.id;
        const quotedMsg = ctx?.quotedMessage;

        const cached = getCachedVv(stanzaId);

        console.log('[VV DEBUG]', {
            stanzaId,
            cached: !!cached,
            cachedType: cached?.type,
            mediaKeys: cached?.media ? Object.keys(cached.media) : [],
            hasUrl: !!cached?.media?.url,
            hasDirectPath: !!cached?.media?.directPath,
            quotedMessageKeys: quotedMsg ? Object.keys(quotedMsg) : []
        });

        const extracted = extractFromQuoted(quotedMsg);

        const target =
            (cached?.media && (cached.media.url || cached.media.directPath)) ? cached :
            (extracted?.media && (extracted.media.url || extracted.media.directPath)) ? extracted :
            extracted || cached;

        if (!target) {
            return m.reply('❌ Reply to a View-Once photo, video, or voice note with *.vv*');
        }

        const isStealthReply = args.includes('stealth_reply');
        const cleanArgs = args.filter(a => a !== 'stealth_reply');

        const defaultRoute = await db.getSetting('vvRoute', 'chat');
        const routeIntent = cleanArgs.length > 0
            ? cleanArgs[0].toLowerCase()
            : String(defaultRoute || 'chat').toLowerCase();

        let targetJid = m.chat;

        if (['dm', 'pm', 'me'].includes(routeIntent)) {
            targetJid = toPnJid(sock.user?.id) || toPnJid(m.sender);
        } else if (cleanArgs.length > 0 && m.mentionedJid?.length > 0) {
            targetJid = toPnJid(m.mentionedJid[0]);
        } else if (routeIntent !== 'chat' && routeIntent.includes('@')) {
            const num = routeIntent.replace(/[^0-9]/g, '');
            if (num) targetJid = `${num}@s.whatsapp.net`;
        } else if (routeIntent !== 'chat' && /^[0-9]+$/.test(routeIntent)) {
            targetJid = `${routeIntent}@s.whatsapp.net`;
        }

        const isOriginalChat = toPnJid(targetJid) === toPnJid(m.chat);
        const msgKey = m.raw?.key || m.key;
        const quoteOpt = isOriginalChat ? { quoted: m.raw || m } : {};

        const originalSender = toPnJid(
            cached?.sender || ctx?.participant || m.quoted?.sender || m.chat
        );

        const senderTag = `@${originalSender.split('@')[0].split(':')[0]}`;
        const origText = target.media?.caption || m.quoted?.text || '';

        const caption =
            `${origText ? `${origText}\n\n` : ''}🔓 *View-Once Revealed*\n👤 *From:* ${senderTag}`;

        try {
            const stream = await downloadContentFromMessage(
                target.media,
                target.dlType
            );

            const chunks = [];
            for await (const chunk of stream) chunks.push(chunk);

            const buffer = Buffer.concat(chunks);

            if (!buffer.length) {
                throw new Error('Downloaded media is empty.');
            }

            if (!isOriginalChat && !isStealthReply && msgKey) {
                sock.sendMessage(m.chat, { delete: msgKey }).catch(() => {});
            }

            if (target.type === 'imageMessage') {
                await sock.sendMessage(
                    targetJid,
                    {
                        image: buffer,
                        caption,
                        mentions: [originalSender],
                        viewOnce: false
                    },
                    quoteOpt
                );
            } else if (target.type === 'videoMessage') {
                await sock.sendMessage(
                    targetJid,
                    {
                        video: buffer,
                        caption,
                        mentions: [originalSender],
                        viewOnce: false
                    },
                    quoteOpt
                );
            } else if (target.type === 'audioMessage') {
                if (!isOriginalChat) {
                    await sock.sendMessage(targetJid, {
                        text: caption,
                        mentions: [originalSender]
                    });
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

            if (isOriginalChat && !isStealthReply) {
                if (m.react) {
                    await m.react('✅').catch(() => {});
                } else if (msgKey) {
                    await sock.sendMessage(m.chat, {
                        react: { text: '✅', key: msgKey }
                    }).catch(() => {});
                }
            }

        } catch (err) {
            console.error('[VV ERROR]', err.message || err);

            const msg = String(err.message || '');
            const isStripped =
                msg.includes('No valid media URL') ||
                msg.includes('directPath');

            if (isOriginalChat && !isStealthReply) {
                await m.reply(
                    isStripped
                        ? '❌ WhatsApp blocked this View-Once media on Web-linked bots (server stripped the file).'
                        : `❌ Failed: ${msg.split('\n')[0]}`
                );
            }
        }
    }
};