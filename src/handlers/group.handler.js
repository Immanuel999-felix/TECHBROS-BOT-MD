const db = require('../database');
const queue = require('../core/queue');
const settings = require('../config/settings');

const LINK_REGEX = /(https?:\/\/)?(www\.)?(chat\.whatsapp\.com|wa\.me)\/[A-Za-z0-9_-]+/i;

exports.handleGroupParticipants = async (sock, event, metadata) => {
    try {
        const { id, participants, action } = event;
        const groupConfig = await db.getGroup(id);
        const groupName = metadata?.subject || 'this group';

        for (const p of participants) {
            const userJid = typeof p === 'string' ? p : (p.phoneNumber || p.id || p.jid);
            if (!userJid || typeof userJid !== 'string') continue;

            const tag = `@${userJid.split('@')[0].split(':')[0]}`;

            if (action === 'add' && groupConfig.welcome) {
                const text = groupConfig.welcomeText
                    .replace(/@user/g, tag)
                    .replace(/@group/g, groupName);

                await queue.enqueue(sock, id, { text, mentions: [userJid] }, {}, false);
            } else if (action === 'remove' && groupConfig.goodbye) {
                const text = groupConfig.goodbyeText
                    .replace(/@user/g, tag)
                    .replace(/@group/g, groupName);

                await queue.enqueue(sock, id, { text, mentions: [userJid] }, {}, false);
            }
        }
    } catch (err) {
        console.error('[GROUP PARTICIPANT ERROR]', err);
    }
};

exports.checkGroupProtections = async (sock, m) => {
    if (!m.isGroup || m.isAdmin || !m.isBotAdmin) return false;

    const groupConfig = await db.getGroup(m.chat);

    if (groupConfig.antilink && LINK_REGEX.test(m.body)) {
        await sock.sendMessage(m.chat, { delete: m.key });

        if (groupConfig.antilinkAction === 'kick') {
            await m.reply(`🚫 *Anti-Link Triggered!* @${m.senderNumber} has been removed for posting links.`, {
                mentions: [m.sender]
            });
            await sock.groupParticipantsUpdate(m.chat, [m.sender], 'remove');
        } else if (groupConfig.antilinkAction === 'warn') {
            const warns = groupConfig.warns || {};
            warns[m.sender] = (warns[m.sender] || 0) + 1;

            if (warns[m.sender] >= settings.maxWarns) {
                delete warns[m.sender];
                await db.updateGroup(m.chat, { warns });
                await m.reply(`🚫 @${m.senderNumber} reached ${settings.maxWarns}/${settings.maxWarns} warnings and has been kicked.`, {
                    mentions: [m.sender]
                });
                await sock.groupParticipantsUpdate(m.chat, [m.sender], 'remove');
            } else {
                await db.updateGroup(m.chat, { warns });
                await m.reply(`⚠️ *Anti-Link Warning (${warns[m.sender]}/${settings.maxWarns}):* @${m.senderNumber}, links are not allowed here!`, {
                    mentions: [m.sender]
                });
            }
        } else {
            await m.reply(`⚠️ @${m.senderNumber}, links are not allowed in this group!`, {
                mentions: [m.sender]
            });
        }
        return true;
    }

    return false;
};
