const axios = require('axios');
const settings = require('../config/settings');
const db = require('../database');
const { getStoredMessage } = require('./antidelete.handler');

const DEFAULT_SAVE_EMOJIS = ['🔖', '📥', '💾'];

let baileysCache = null;
async function getBaileys() {
    if (!baileysCache) {
        baileysCache = await import('@whiskeysockets/baileys');
    }
    return baileysCache;
}

async function resolveCleanJid(sock, jid) {
    if (!jid) return '';
    let resolved = jid;
    if (resolved.endsWith('@lid') && sock.signalRepository?.lidMapping?.getPNForLID) {
        const pn = await sock.signalRepository.lidMapping.getPNForLID(resolved).catch(() => null);
        if (pn) resolved = pn;
    }
    return resolved.split('@')[0].split(':')[0];
}

async function processGrab(sock, targetKey, emojiText, sourceChat) {
    const botNumber = (sock.user?.id || '').split('@')[0].split(':')[0];
    const ownerDm = `${botNumber}@s.whatsapp.net`;

    const targetId = targetKey?.id;
    const targetServerId = targetKey?.server_id;
    if (!targetId && !targetServerId) return;

    let cachedMsg = getStoredMessage(targetId) || getStoredMessage(targetServerId);

    // Live fetch fallback for WhatsApp Channels (@newsletter)
    if ((!cachedMsg || !cachedMsg.message) && sourceChat?.endsWith('@newsletter') && sock.newsletterFetchMessages) {
        try {
            const fetched = await sock.newsletterFetchMessages(sourceChat, 30, 0, 0);
            const list = Array.isArray(fetched) ? fetched : (fetched?.messages || []);
            cachedMsg = list.find(
                (item) =>
                    String(item.key?.id) === String(targetId) ||
                    String(item.key?.server_id) === String(targetId) ||
                    String(item.key?.server_id) === String(targetServerId)
            );
        } catch (e) {
            console.error('[CHANNEL FETCH FALLBACK ERROR]', e?.message || e);
        }
    }

    if (!cachedMsg || !cachedMsg.message) {
        await sock.sendMessage(ownerDm, {
            text: `⚠️ *Emoji Grabber:* Message not in cache (sent before bot booted, or WhatsApp withheld View-Once media from linked devices).`
        });
        return;
    }

    const { downloadContentFromMessage, getContentType, normalizeMessageContent } = await getBaileys();

    const rawStr = JSON.stringify(cachedMsg.message);
    const isViewOnce =
        rawStr.includes('viewOnceMessage') ||
        rawStr.includes('"viewOnce":true');

    const content = normalizeMessageContent(cachedMsg.message) || cachedMsg.message;
    const type = getContentType(content);

    const authorRaw = cachedMsg.key?.participant || sourceChat;
    const authorNum = await resolveCleanJid(sock, authorRaw);
    const authorJid = authorNum && !sourceChat.endsWith('@newsletter') ? `${authorNum}@s.whatsapp.net` : null;
    const mentions = authorJid ? [authorJid] : [];

    let sourceLabel = `DM with @${authorNum}`;
    if (sourceChat === 'status@broadcast') {
        sourceLabel = `WhatsApp Status (@${authorNum})`;
    } else if (sourceChat.endsWith('@g.us')) {
        const meta = await sock.groupMetadata(sourceChat).catch(() => null);
        const gName = meta?.subject || sourceChat.split('@')[0];
        sourceLabel = `Group: *${gName}* (by @${authorNum})`;
    } else if (sourceChat.endsWith('@newsletter')) {
        const meta = await sock.newsletterMetadata?.('jid', sourceChat).catch(() => null);
        const chName = meta?.name || sourceChat.split('@')[0];
        sourceLabel = `Channel: *${chName}*`;
    }

    const voTag = isViewOnce ? `\n🔓 *Type:* View-Once Media` : '';
    const header = `🔖 *SAVED VIA EMOJI (${emojiText})*\n📍 *From:* ${sourceLabel}${voTag}\n\n`;

    if (type === 'conversation' || type === 'extendedTextMessage') {
        const text = content.conversation || content.extendedTextMessage?.text || '';
        await sock.sendMessage(ownerDm, { text: header + text, mentions });
    } else if (['imageMessage', 'videoMessage', 'audioMessage', 'stickerMessage', 'documentMessage'].includes(type)) {
        const mediaObj = content[type];
        const mediaType = type.replace('Message', '');
        let buffer = Buffer.from([]);

        if (mediaObj?.mediaKey) {
            const stream = await downloadContentFromMessage(mediaObj, mediaType);
            for await (const chunk of stream) {
                buffer = Buffer.concat([buffer, chunk]);
            }
        } else if (mediaObj?.url) {
            const res = await axios.get(mediaObj.url, { responseType: 'arraybuffer' });
            buffer = Buffer.from(res.data);
        } else if (mediaObj?.directPath) {
            const res = await axios.get(`https://mmg.whatsapp.net${mediaObj.directPath}`, {
                responseType: 'arraybuffer'
            });
            buffer = Buffer.from(res.data);
        }

        if (!buffer.length) {
            await sock.sendMessage(ownerDm, {
                text: `${header}⚠️ WhatsApp stripped the media file from this View-Once/stub message on linked devices.`
            });
            return;
        }

        const caption = header + (mediaObj?.caption || '');
        if (type === 'imageMessage') {
            await sock.sendMessage(ownerDm, { image: buffer, caption, mentions });
        } else if (type === 'videoMessage') {
            await sock.sendMessage(ownerDm, { video: buffer, caption, mentions });
        } else if (type === 'audioMessage') {
            await sock.sendMessage(ownerDm, {
                text: header + '🎤 _(Saved Voice Note / Audio)_',
                mentions
            });
            await sock.sendMessage(ownerDm, {
                audio: buffer,
                mimetype: 'audio/mp4',
                ptt: mediaObj?.ptt || false
            });
        } else if (type === 'stickerMessage') {
            await sock.sendMessage(ownerDm, {
                text: header + '🏷️ _(Saved Sticker)_',
                mentions
            });
            await sock.sendMessage(ownerDm, { sticker: buffer });
        } else if (type === 'documentMessage') {
            await sock.sendMessage(ownerDm, {
                document: buffer,
                mimetype: mediaObj?.mimetype || 'application/octet-stream',
                fileName: mediaObj?.fileName || 'saved_file',
                caption,
                mentions
            });
        }
    }

    console.log(`🔖 [EMOJI GRABBER] Saved ${type} from ${sourceLabel} to Owner DM`);
}

exports.handleEmojiReaction = async (sock, rawMsg) => {
    try {
        const reaction = rawMsg.message?.reactionMessage;
        if (!reaction || !reaction.text) return false;

        const botNumber = (sock.user?.id || '').split('@')[0].split(':')[0];
        const reactorNum = rawMsg.key.fromMe
            ? botNumber
            : await resolveCleanJid(sock, rawMsg.key.participant || rawMsg.key.remoteJid);

        const isOwner = rawMsg.key.fromMe || reactorNum === botNumber || settings.owners.includes(reactorNum);
        if (!isOwner) return false;

        const saveEmojis = await db.getSetting('saveEmojis', DEFAULT_SAVE_EMOJIS);
        if (!saveEmojis.includes(reaction.text.trim())) return false;

        const sourceChat = reaction.key?.remoteJid || rawMsg.key.remoteJid;
        await processGrab(sock, reaction.key, reaction.text.trim(), sourceChat);
        return true;
    } catch (err) {
        console.error('[EMOJI GRABBER UPSERT ERROR]', err);
        return true;
    }
};

exports.handleNativeReactions = async (sock, reactions) => {
    try {
        const botNumber = (sock.user?.id || '').split('@')[0].split(':')[0];
        const saveEmojis = await db.getSetting('saveEmojis', DEFAULT_SAVE_EMOJIS);

        for (const item of reactions) {
            const { key, reaction } = item;
            if (!reaction?.text) continue;

            const reactorNum = reaction.key?.fromMe
                ? botNumber
                : await resolveCleanJid(sock, reaction.key?.participant || key?.participant || key?.remoteJid);

            const isOwner = reaction.key?.fromMe || reactorNum === botNumber || settings.owners.includes(reactorNum);
            if (!isOwner) continue;
            if (!saveEmojis.includes(reaction.text.trim())) continue;

            await processGrab(sock, key, reaction.text.trim(), key?.remoteJid);
        }
    } catch (err) {
        console.error('[EMOJI GRABBER NATIVE REACTION ERROR]', err);
    }
};
