const db = require('../database');

const EXPLOIT_KEYS = [
    'interactiveMessage',
    'nativeFlowMessage',
    'carouselMessage',
    'orderMessage',
    'paymentInviteMessage',
    'listMessage',
    'listResponseMessage',
    'buttonsMessage',
    'templateMessage',
    'newsletterAdminInviteMessage',
    'scheduledCallCreationMessage',
    'callLogMesssage'
];

/**
 * Scans every incoming message for WhatsApp crash/lag bugs.
 * Returns true if a bug was detected and neutralized (caller should stop processing).
 */
async function checkAndNeutralize(sock, m) {
    try {
        if (!m || m.key?.fromMe) return false;

        const enabled = (await db.getSetting('antibug', 'on')) === 'on';
        if (!enabled) return false;

        const rawMsg = m.raw?.message || m.message || {};
        const rawJson = JSON.stringify(rawMsg);
        const text = m.text || m.body || '';

        // 1. Oversized raw payload (catches unknown/new crash bugs)
        const isOversized = rawJson.length > 35000;

        // 2. Invisible / zero-width / Zalgo character flood (Blank & lag bugs)
        const invisibleChars = text.match(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u0300-\u036F]/g) || [];
        const isTextBug = invisibleChars.length > 500 || text.length > 8000;

        // 3. Mention & vCard floods
        const mentions = rawMsg?.extendedTextMessage?.contextInfo?.mentionedJid || [];
        const contactsCount = rawMsg?.contactsArrayMessage?.contacts?.length || 0;
        const isFlood = mentions.length > 50 || contactsCount > 10;

        // 4. Known WhatsApp exploit/crash wrappers
        const hasExploit = EXPLOIT_KEYS.some((key) => rawJson.includes(`"${key}"`));

        // 5. Fake document page-count bug
        const isFakeDoc = (rawMsg?.documentMessage?.pageCount || 0) > 5000;

        if (!isOversized && !isTextBug && !isFlood && !hasExploit && !isFakeDoc) {
            return false;
        }

        const chatId = m.chat || m.key?.remoteJid;
        const sender = m.sender || m.key?.participant || chatId;
        const isGroup = chatId?.endsWith('@g.us');

        console.warn(`🛡️ [ANTI-BUG] Neutralized malicious payload from ${sender} (${rawJson.length} bytes)`);

        if (isGroup) {
            // Delete the bug message in the group & attempt to kick the sender
            await sock.sendMessage(chatId, { delete: m.key }).catch(() => {});
            if (sender) {
                await sock.groupParticipantsUpdate(chatId, [sender], 'remove').catch(() => {});
            }
        } else {
            // In DM: Block attacker immediately & wipe the chat thread
            if (sender) {
                await sock.updateBlockStatus(sender, 'block').catch(() => {});
            }
            await sock.chatModify(
                {
                    delete: true,
                    lastMessages: [
                        {
                            key: m.key,
                            messageTimestamp: m.raw?.messageTimestamp || Math.floor(Date.now() / 1000)
                        }
                    ]
                },
                chatId
            ).catch(() => {});
        }

        return true;
    } catch (err) {
        console.error('[ANTI-BUG ERROR]', err.message);
        return false;
    }
}

module.exports = { checkAndNeutralize };
