const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const { cleanId, isGroup, getGroupRoles, isOwner, toPnJid } = require('../../utils/jid');

// ==========================================
// 1. SQLITE WAL DATABASE (Per-Group Configs)
// ==========================================
const dbDir = path.join(process.cwd(), 'database');
if (!fs.existsSync(dbDir)) fs.mkdirSync(dbDir, { recursive: true });

const db = new Database(path.join(dbDir, 'groups.db'));
db.pragma('journal_mode = WAL');

db.exec(`
    CREATE TABLE IF NOT EXISTS group_settings (
        jid TEXT PRIMARY KEY,
        antilink INTEGER DEFAULT 0,
        antilink_action TEXT DEFAULT 'warn',
        welcome INTEGER DEFAULT 0,
        welcome_msg TEXT DEFAULT '👋 Welcome @user to *@group*! Enjoy your stay.',
        goodbye INTEGER DEFAULT 0,
        goodbye_msg TEXT DEFAULT '👋 @user left *@group*.',
        max_warns INTEGER DEFAULT 3
    );

    CREATE TABLE IF NOT EXISTS group_warns (
        group_jid TEXT NOT NULL,
        user_jid TEXT NOT NULL,
        count INTEGER DEFAULT 0,
        PRIMARY KEY (group_jid, user_jid)
    );
`);

function getSettings(jid) {
    let row = db.prepare('SELECT * FROM group_settings WHERE jid = ?').get(jid);
    if (!row) {
        db.prepare('INSERT INTO group_settings (jid) VALUES (?)').run(jid);
        row = db.prepare('SELECT * FROM group_settings WHERE jid = ?').get(jid);
    }
    return row;
}

function setSetting(jid, col, val) {
    const allowed = ['antilink', 'antilink_action', 'welcome', 'welcome_msg', 'goodbye', 'goodbye_msg', 'max_warns'];
    if (!allowed.includes(col)) return;
    getSettings(jid);
    db.prepare(`UPDATE group_settings SET ${col} = ? WHERE jid = ?`).run(val, jid);
}

function addWarn(groupJid, userJid) {
    const key = cleanId(userJid);
    db.prepare(`
        INSERT INTO group_warns (group_jid, user_jid, count)
        VALUES (?, ?, 1)
        ON CONFLICT(group_jid, user_jid) DO UPDATE SET count = count + 1
    `).run(groupJid, key);
    return getWarns(groupJid, userJid);
}

function getWarns(groupJid, userJid) {
    const key = cleanId(userJid);
    const row = db.prepare('SELECT count FROM group_warns WHERE group_jid = ? AND user_jid = ?').get(groupJid, key);
    return row ? row.count : 0;
}

function resetWarns(groupJid, userJid) {
    const key = cleanId(userJid);
    db.prepare('DELETE FROM group_warns WHERE group_jid = ? AND user_jid = ?').run(groupJid, key);
}

// ==========================================
// 2. HELPERS
// ==========================================
const LINK_REGEX = /(?:https?:\/\/|www\.|chat\.whatsapp\.com\/|whatsapp\.com\/channel\/|t\.me\/|discord\.gg\/)\S+/i;

function getTargetUser(m, args = []) {
    const mentioned = m.mentionedJid || m.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
    if (mentioned.length > 0) return mentioned[0];
    if (m.quoted?.sender) return m.quoted.sender;
    const quotedPart = m.message?.extendedTextMessage?.contextInfo?.participant;
    if (quotedPart) return quotedPart;
    const num = cleanId(args[0] || '');
    if (num.length >= 10) return toPnJid(num);
    return null;
}

// ==========================================
// 3. REAL-TIME HOOKS (Anti-Link + Welcome)
// ==========================================
async function handleGroupProtection(sock, m) {
    if (!isGroup(m.chat) || m.key?.fromMe) return false;
    const cfg = getSettings(m.chat);
    if (!cfg.antilink) return false;

    const body = m.text || m.body || '';
    if (!LINK_REGEX.test(body)) return false;

    try {
        const { isSenderAdmin, isBotAdmin } = await getGroupRoles(sock, m.chat, m.sender);
        if (isSenderAdmin || !isBotAdmin) return false;

        await sock.sendMessage(m.chat, { delete: m.key });
        const tag = `@${cleanId(m.sender)}`;

        if (cfg.antilink_action === 'kick') {
            await sock.sendMessage(m.chat, {
                text: `🚫 *ANTI-LINK:* ${tag} was removed for posting a link.`,
                mentions: [m.sender]
            });
            await sock.groupParticipantsUpdate(m.chat, [m.sender], 'remove');
            return true;
        }

        if (cfg.antilink_action === 'warn') {
            const count = addWarn(m.chat, m.sender);
            const max = cfg.max_warns || 3;
            if (count >= max) {
                resetWarns(m.chat, m.sender);
                await sock.sendMessage(m.chat, {
                    text: `🚫 *ANTI-LINK:* ${tag} hit *${count}/${max}* warnings and was removed.`,
                    mentions: [m.sender]
                });
                await sock.groupParticipantsUpdate(m.chat, [m.sender], 'remove');
            } else {
                await sock.sendMessage(m.chat, {
                    text: `⚠️ *ANTI-LINK:* Links are not allowed, ${tag}! Warning *${count}/${max}*.`,
                    mentions: [m.sender]
                });
            }
            return true;
        }

        await sock.sendMessage(m.chat, {
            text: `🚫 *ANTI-LINK:* Links are not allowed here, ${tag}.`,
            mentions: [m.sender]
        });
        return true;
    } catch (err) {
        console.error('[ANTILINK ERROR]:', err.message);
        return false;
    }
}

async function handleGroupParticipants(sock, update) {
    try {
        const { id, participants, action } = update;
        if (!isGroup(id) || !participants?.length) return;

        const cfg = getSettings(id);
        if (action === 'add' && !cfg.welcome) return;
        if (action === 'remove' && !cfg.goodbye) return;
        if (!['add', 'remove'].includes(action)) return;

        const meta = await sock.groupMetadata(id);
        const template = action === 'add' ? cfg.welcome_msg : cfg.goodbye_msg;

        for (const jid of participants) {
            const text = template
                .replace(/@user/gi, `@${cleanId(jid)}`)
                .replace(/@group/gi, meta.subject || 'this group')
                .replace(/@count/gi, String(meta.participants?.length || ''));

            await sock.sendMessage(id, { text, mentions: [jid] });
        }
    } catch (err) {
        console.error('[GROUP PARTICIPANTS ERROR]:', err.message);
    }
}

// ==========================================
// 4. ALL-IN-ONE GROUP COMMANDS (18 Commands)
// ==========================================
module.exports = {
    name: 'group',
    aliases: [
        'antilink', 'alink',
        'welcome', 'goodbye',
        'warn', 'resetwarn', 'unwarn', 'warns',
        'kick', 'remove', 'add',
        'promote', 'demote',
        'mute', 'close', 'unmute', 'open',
        'hidetag', 'htag', 'tagall', 'everyone',
        'link', 'gclink', 'revoke', 'resetlink',
        'setname', 'setdesc', 'del', 'delete',
        'groupinfo', 'ginfo'
    ],
    category: 'group',
    description: 'All-in-one Group Fortress (18 admin, moderation & protection commands).',
    handleGroupProtection,
    handleGroupParticipants,

    async execute(sock, m, args) {
        if (!isGroup(m.chat)) {
            return m.reply('❌ Group commands only work inside a WhatsApp group.');
        }

        const rawBody = (m.body || m.text || '').trim();
        const cmd = (rawBody.split(/\s+/)[0] || '').replace(/^[.!#/]/, '').toLowerCase();
        const text = args.join(' ').trim();

        try {
            const { meta, participants, isSenderAdmin, isBotAdmin } = await getGroupRoles(sock, m.chat, m.sender);
            const ownerOverride = await isOwner(sock, m.sender, m.key?.fromMe);
            const isAdmin = isSenderAdmin || ownerOverride;
            const cfg = getSettings(m.chat);

            // --- GROUP MENU / INFO ---
            if (['group', 'groupinfo', 'ginfo'].includes(cmd)) {
                const admins = participants.filter(p => p.admin).length;
                return m.reply(
                    `🏰 *${meta.subject}*\n` +
                    `👥 Members: *${participants.length}* (${admins} admins)\n` +
                    `🛡️ Anti-Link: *${cfg.antilink ? `ON (${cfg.antilink_action.toUpperCase()})` : 'OFF'}*\n` +
                    `👋 Welcome: *${cfg.welcome ? 'ON' : 'OFF'}* | Goodbye: *${cfg.goodbye ? 'ON' : 'OFF'}*\n\n` +
                    `*Admin Commands:*\n` +
                    `\`.antilink\` | \`.welcome\` | \`.goodbye\`\n` +
                    `\`.warn\` | \`.resetwarn\` | \`.kick\` | \`.add\`\n` +
                    `\`.promote\` | \`.demote\` | \`.mute\` | \`.unmute\`\n` +
                    `\`.hidetag\` | \`.tagall\` | \`.del\`\n` +
                    `\`.link\` | \`.revoke\` | \`.setname\` | \`.setdesc\``
                );
            }

            if (!isAdmin) return m.reply('❌ Only group admins can use this command.');

            // --- HIDETAG ---
            if (['hidetag', 'htag'].includes(cmd)) {
                const msg = text || m.quoted?.text || '📢 Attention everyone!';
                return sock.sendMessage(m.chat, { text: msg, mentions: participants.map(p => p.id) }, { quoted: m.raw || m });
            }

            // --- TAGALL ---
            if (['tagall', 'everyone'].includes(cmd)) {
                const header = text ? `📢 *${text}*\n\n` : `📢 *Group Mention (${participants.length})*\n\n`;
                const list = participants.map((p, i) => `${i + 1}. @${cleanId(p.id)}`).join('\n');
                return sock.sendMessage(m.chat, { text: header + list, mentions: participants.map(p => p.id) }, { quoted: m.raw || m });
            }

            // --- WELCOME / GOODBYE ---
            if (cmd === 'welcome' || cmd === 'goodbye') {
                const opt = (args[0] || '').toLowerCase();
                const msgCol = cmd === 'welcome' ? 'welcome_msg' : 'goodbye_msg';

                if (!opt) {
                    return m.reply(
                        `👋 *${cmd.toUpperCase()} Settings*\n` +
                        `• Status: *${cfg[cmd] ? 'ON' : 'OFF'}*\n` +
                        `• Message: ${cfg[msgCol]}\n\n` +
                        `Use \`.${cmd} on\`, \`.${cmd} off\`, or \`.${cmd} set Your message @user @group\``
                    );
                }
                if (opt === 'on') { setSetting(m.chat, cmd, 1); return m.reply(`✅ *${cmd}* enabled.`); }
                if (opt === 'off') { setSetting(m.chat, cmd, 0); return m.reply(`✅ *${cmd}* disabled.`); }
                if (opt === 'set' && args.length > 1) {
                    const custom = args.slice(1).join(' ');
                    setSetting(m.chat, cmd, 1);
                    setSetting(m.chat, msgCol, custom);
                    return m.reply(`✅ Custom *${cmd}* message saved & enabled.`);
                }
                return m.reply(`❌ Use \`.${cmd} on\`, \`.${cmd} off\`, or \`.${cmd} set <text>\`.`);
            }

            // --- ANTILINK ---
            if (['antilink', 'alink'].includes(cmd)) {
                if (!isBotAdmin) return m.reply('❌ Make me an admin first so I can delete links.');
                const opt = (args[0] || '').toLowerCase();

                if (!opt) {
                    return m.reply(
                        `🛡️ *Anti-Link:* ${cfg.antilink ? 'ON' : 'OFF'} (${cfg.antilink_action.toUpperCase()})\n` +
                        `Options: \`.antilink on | off | delete | warn | kick\``
                    );
                }
                if (opt === 'on') { setSetting(m.chat, 'antilink', 1); return m.reply(`✅ Anti-Link ON (${cfg.antilink_action.toUpperCase()}).`); }
                if (opt === 'off') { setSetting(m.chat, 'antilink', 0); return m.reply('✅ Anti-Link OFF.'); }
                if (['delete', 'warn', 'kick'].includes(opt)) {
                    setSetting(m.chat, 'antilink', 1);
                    setSetting(m.chat, 'antilink_action', opt);
                    return m.reply(`✅ Anti-Link set to *${opt.toUpperCase()}* mode.`);
                }
                return m.reply('❌ Use `on`, `off`, `delete`, `warn`, or `kick`.');
            }

            // --- WARN / RESETWARN ---
            if (['warn', 'resetwarn', 'unwarn', 'warns'].includes(cmd)) {
                const target = getTargetUser(m, args);
                if (!target) return m.reply('❌ Reply to a user or `@mention` them.');
                const tag = `@${cleanId(target)}`;

                if (cmd === 'warns') {
                    const c = getWarns(m.chat, target);
                    return sock.sendMessage(m.chat, { text: `ℹ️ ${tag} has *${c}/${cfg.max_warns}* warnings.`, mentions: [target] });
                }
                if (cmd === 'resetwarn' || cmd === 'unwarn') {
                    resetWarns(m.chat, target);
                    return sock.sendMessage(m.chat, { text: `✅ Warnings cleared for ${tag}.`, mentions: [target] });
                }

                const count = addWarn(m.chat, target);
                const reason = args.filter(a => !a.startsWith('@')).join(' ') || 'Rule violation';
                if (count >= cfg.max_warns) {
                    resetWarns(m.chat, target);
                    await sock.sendMessage(m.chat, { text: `🚫 ${tag} reached *${count}/${cfg.max_warns}* warnings (${reason}). Removing...`, mentions: [target] });
                    if (isBotAdmin) await sock.groupParticipantsUpdate(m.chat, [target], 'remove');
                    else await m.reply('⚠️ Make me an admin so I can auto-kick.');
                    return;
                }
                return sock.sendMessage(m.chat, { text: `⚠️ *WARNING (${count}/${cfg.max_warns})*\nUser: ${tag}\nReason: ${reason}`, mentions: [target] });
            }

            // Everything below requires Bot to be Admin
            if (!isBotAdmin) return m.reply('❌ Make me a group admin first to run this command.');

            // --- MUTE / UNMUTE ---
            if (['mute', 'close'].includes(cmd)) {
                await sock.groupSettingUpdate(m.chat, 'announcement');
                return m.reply('🔒 Group locked. Only admins can message now.');
            }
            if (['unmute', 'open'].includes(cmd)) {
                await sock.groupSettingUpdate(m.chat, 'not_announcement');
                return m.reply('🔓 Group unlocked. Everyone can message now.');
            }

            // --- LINK / REVOKE ---
            if (['link', 'gclink'].includes(cmd)) {
                const code = await sock.groupInviteCode(m.chat);
                return m.reply(`🔗 *Group Invite Link:*\nhttps://chat.whatsapp.com/${code}`);
            }
            if (['revoke', 'resetlink'].includes(cmd)) {
                await sock.groupRevokeInvite(m.chat);
                return m.reply('🔄 Group invite link has been reset.');
            }

            // --- SETNAME / SETDESC ---
            if (cmd === 'setname') {
                if (!text) return m.reply('❌ Provide the new group name: `.setname Techbros HQ`');
                await sock.groupUpdateSubject(m.chat, text);
                return m.reply(`✅ Group name updated to *${text}*.`);
            }
            if (cmd === 'setdesc') {
                if (!text) return m.reply('❌ Provide the new description: `.setdesc Welcome!`');
                await sock.groupUpdateDescription(m.chat, text);
                return m.reply('✅ Group description updated.');
            }

            // --- DELETE MESSAGE ---
            if (['del', 'delete'].includes(cmd)) {
                if (!m.quoted) return m.reply('❌ Reply to the message you want to delete.');
                const delKey = {
                    remoteJid: m.chat,
                    fromMe: m.quoted.key?.fromMe || false,
                    id: m.quoted.key?.id || m.quoted.id,
                    participant: m.quoted.sender || m.quoted.key?.participant
                };
                await sock.sendMessage(m.chat, { delete: delKey });
                return;
            }

            // --- KICK / ADD / PROMOTE / DEMOTE ---
            const target = getTargetUser(m, args);
            if (!target) return m.reply(`❌ Reply to a user, @mention them, or pass their number (e.g. \`.${cmd} 23480...\`).`);
            const tag = `@${cleanId(target)}`;

            if (cmd === 'promote') {
                await sock.groupParticipantsUpdate(m.chat, [target], 'promote');
                return sock.sendMessage(m.chat, { text: `👑 ${tag} is now an admin.`, mentions: [target] });
            }
            if (cmd === 'demote') {
                await sock.groupParticipantsUpdate(m.chat, [target], 'demote');
                return sock.sendMessage(m.chat, { text: `📉 ${tag} has been demoted.`, mentions: [target] });
            }
            if (cmd === 'add') {
                await sock.groupParticipantsUpdate(m.chat, [target], 'add');
                return sock.sendMessage(m.chat, { text: `➕ Attempted to add ${tag}.`, mentions: [target] });
            }
            if (['kick', 'remove'].includes(cmd)) {
                await sock.groupParticipantsUpdate(m.chat, [target], 'remove');
                return sock.sendMessage(m.chat, { text: `👢 ${tag} has been removed.`, mentions: [target] });
            }
        } catch (err) {
            console.error(`[GROUP CMD ${cmd} ERROR]:`, err);
            return m.reply(`❌ Action failed: ${err.message.split('\n')[0]}`);
        }
    }
};
