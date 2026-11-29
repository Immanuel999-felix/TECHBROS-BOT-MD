const fs = require('fs');
const os = require('os');
const path = require('path');
const { exec } = require('child_process');
const Database = require('better-sqlite3');

const { isOwner, cleanId, toPnJid, isGroup } = require('../../utils/jid');
const { getBotBanner } = require('../../utils/assets');
const { sendButtons } = require('../../utils/buttons');

// ==========================================
// 1. SQLITE WAL DATABASE (Dynamic System Config)
// ==========================================
const dbDir = path.join(process.cwd(), 'database');
if (!fs.existsSync(dbDir)) fs.mkdirSync(dbDir, { recursive: true });

const db = new Database(path.join(dbDir, 'system.db'));
db.pragma('journal_mode = WAL');

db.exec(`
    CREATE TABLE IF NOT EXISTS bot_config (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );
`);

const stmtGet = db.prepare('SELECT value FROM bot_config WHERE key = ?');
const stmtSet = db.prepare(`
    INSERT INTO bot_config (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
`);

function getConfig(key, fallback = '') {
    const row = stmtGet.get(key);
    return row ? row.value : fallback;
}

function setConfig(key, value) {
    stmtSet.run(key, String(value));
    // Sync directly to process.env so message.handler.js & buttons.js update live
    if (key === 'mode') process.env.MODE = String(value);
    if (key === 'prefix') process.env.PREFIX = String(value);
    if (key === 'buttons') process.env.USE_BUTTONS = String(value);
    if (key === 'antidelete') process.env.ANTIDELETE = String(value);
}

// Hydrate saved settings into process.env on boot
function hydrateSystemConfig() {
    const savedMode = getConfig('mode');
    const savedPrefix = getConfig('prefix');
    const savedButtons = getConfig('buttons');
    const savedAntidelete = getConfig('antidelete');

    if (savedMode) process.env.MODE = savedMode;
    if (savedPrefix) process.env.PREFIX = savedPrefix;
    if (savedButtons) process.env.USE_BUTTONS = savedButtons;
    if (savedAntidelete) process.env.ANTIDELETE = savedAntidelete;
}
hydrateSystemConfig();

// ==========================================
// 2. HELPERS
// ==========================================
function formatUptime(sec) {
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = Math.floor(sec % 60);
    return `${d ? d + 'd ' : ''}${h}h ${m}m ${s}s`;
}

function formatBytes(bytes) {
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function scanAllCommands() {
    const categories = {};
    const commandsDir = path.join(process.cwd(), 'src', 'commands');
    if (!fs.existsSync(commandsDir)) return categories;

    const scan = (dir, folderCat = 'general') => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const fullPath = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                scan(fullPath, entry.name.toLowerCase());
            } else if (entry.isFile() && entry.name.endsWith('.js')) {
                try {
                    const cmd = require(fullPath);
                    if (!cmd?.name) continue;
                    const cat = (cmd.category || folderCat).toUpperCase();
                    if (!categories[cat]) categories[cat] = [];
                    categories[cat].push(cmd.name);
                    if (Array.isArray(cmd.aliases) && cmd.aliases.length > 0 && cmd.aliases.length <= 30) {
                        // Show primary aliases for mega-files (group/system)
                        if (['group', 'system'].includes(cmd.name)) {
                            categories[cat].push(...cmd.aliases);
                        }
                    }
                } catch (_) {}
            }
        }
    };

    scan(commandsDir);
    return categories;
}

function getTargetJid(m, args = []) {
    const mentioned = m.mentionedJid || m.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
    if (mentioned.length > 0) return mentioned[0];
    if (m.quoted?.sender) return m.quoted.sender;
    const num = cleanId(args[0] || '');
    if (num.length >= 10) return toPnJid(num);
    if (!isGroup(m.chat)) return m.chat;
    return null;
}

// ==========================================
// 3. REAL-TIME HOOK (Anti-Call)
// ==========================================
async function handleAntiCall(sock, calls = []) {
    if (getConfig('anticall', 'off') !== 'on') return;
    for (const call of calls) {
        if (call.status !== 'offer') continue;
        try {
            await sock.rejectCall(call.id, call.from);
            await sock.sendMessage(call.from, {
                text: `📵 *ANTI-CALL:* Calls are disabled on *${process.env.BOT_NAME || 'TECHBROS-MD ❄️'}*. Please send a text message instead.`
            });
        } catch (err) {
            console.error('[ANTICALL ERROR]:', err.message);
        }
    }
}

// ==========================================
// 4. ALL-IN-ONE SYSTEM COMMANDS (16 Commands)
// ==========================================
module.exports = {
    name: 'system',
    aliases: [
        'ping', 'speed', 'alive', 'runtime', 'uptime',
        'menu', 'help', 'allmenu',
        'mode', 'setprefix', 'anticall', 'buttons', 'antidelete',
        'block', 'unblock', 'setpp', 'bc', 'broadcast',
        'restart', 'reboot', 'update', 'sysinfo'
    ],
    category: 'system',
    description: 'All-in-one System, Diagnostics & Owner Control Suite.',
    handleAntiCall,
    getConfig,
    setConfig,

    async execute(sock, m, args) {
        const prefix = process.env.PREFIX || '.';
        const botName = process.env.BOT_NAME || 'TECHBROS-MD ❄️';
        const rawBody = (m.body || m.text || '').trim();
        const cmd = (rawBody.split(/\s+/)[0] || '').slice(prefix.length).toLowerCase();
        const text = args.join(' ').trim();

        // ------------------------------------------
        // PUBLIC COMMANDS (Anyone can run)
        // ------------------------------------------

        // --- PING / SPEED ---
        if (['ping', 'speed'].includes(cmd)) {
            const start = Date.now();
            const sent = await sock.sendMessage(m.chat, { text: '⚡ Measuring speed...' }, { quoted: m.raw || m });
            const latency = Date.now() - start;
            const mem = process.memoryUsage();

            return sock.sendMessage(m.chat, {
                text:
                    `⚡ *${botName} — Pong!*\n\n` +
                    `• *Latency:* ${latency} ms\n` +
                    `• *Uptime:* ${formatUptime(process.uptime())}\n` +
                    `• *RAM:* ${formatBytes(mem.rss)} / ${formatBytes(os.totalmem())}\n` +
                    `• *Mode:* ${(process.env.MODE || 'public').toUpperCase()}`,
                edit: sent.key
            });
        }

        // --- ALIVE / RUNTIME / SYSINFO ---
        if (['alive', 'runtime', 'uptime', 'sysinfo'].includes(cmd)) {
            const mem = process.memoryUsage();
            const body =
                `❄️ *System Status*\n\n` +
                `• *Uptime:* ${formatUptime(process.uptime())}\n` +
                `• *RAM Usage:* ${formatBytes(mem.rss)}\n` +
                `• *Platform:* ${os.platform()} (${os.arch()})\n` +
                `• *Node.js:* ${process.version}\n` +
                `• *Mode:* ${(process.env.MODE || 'public').toUpperCase()}\n` +
                `• *Prefix:* \`${prefix}\`\n` +
                `• *Anti-Call:* ${getConfig('anticall', 'off').toUpperCase()}`;

            return sendButtons(sock, m.chat, {
                title: botName,
                body,
                footer: 'Powered by Realest_ice❄️ & VIDZ 🤟🏻',
                image: getBotBanner(),
                quoted: m.raw || m,
                buttons: [
                    { type: 'reply', text: '📋 Open Menu', id: `${prefix}menu` },
                    { type: 'reply', text: '⚡ Speed Test', id: `${prefix}ping` }
                ]
            });
        }

        // --- MENU / HELP ---
        if (['menu', 'help', 'allmenu', 'system'].includes(cmd)) {
            const cats = scanAllCommands();
            let menuBody =
                `👋 Hello *${m.pushName || 'User'}*\n` +
                `• *Mode:* ${(process.env.MODE || 'public').toUpperCase()} | *Prefix:* \`${prefix}\`\n` +
                `• *Uptime:* ${formatUptime(process.uptime())}\n\n`;

            for (const [cat, list] of Object.entries(cats)) {
                const unique = [...new Set(list)].slice(0, 25);
                menuBody += `*╭─「 ${cat} 」*\n`;
                menuBody += unique.map(c => `│ ▸ ${prefix}${c}`).join('\n');
                menuBody += `\n*╰───────────*\n\n`;
            }

            return sendButtons(sock, m.chat, {
                title: `${botName} — Command Center`,
                body: menuBody.trim(),
                footer: 'TECHBROS-MD ❄️ | Realest_ice & VIDZ',
                image: getBotBanner(),
                quoted: m.raw || m,
                buttons: [
                    { type: 'reply', text: '⚡ Ping', id: `${prefix}ping` },
                    { type: 'reply', text: '📊 System Info', id: `${prefix}alive` }
                ]
            });
        }

        // ------------------------------------------
        // OWNER-ONLY COMMANDS (LID-Safe via jid.js)
        // ------------------------------------------
        const owner = await isOwner(sock, m.sender, m.key?.fromMe);
        if (!owner) {
            return m.reply('❌ This is an *Owner-Only* system command.');
        }

        // --- MODE (public / private) ---
        if (cmd === 'mode') {
            const opt = (args[0] || '').toLowerCase();
            if (!['public', 'private'].includes(opt)) {
                return m.reply(`⚙️ Current Mode: *${(process.env.MODE || 'public').toUpperCase()}*\nUse \`.mode public\` or \`.mode private\`.`);
            }
            setConfig('mode', opt);
            return m.reply(`✅ Bot mode switched to *${opt.toUpperCase()}* (saved to SQLite).`);
        }

        // --- SETPREFIX ---
        if (cmd === 'setprefix') {
            const newPrefix = args[0];
            if (!newPrefix || newPrefix.length > 3) {
                return m.reply(`⚙️ Current Prefix: \`${prefix}\`\nUsage: \`${prefix}setprefix !\``);
            }
            setConfig('prefix', newPrefix);
            return m.reply(`✅ Prefix updated live to \`${newPrefix}\`.`);
        }

        // --- ANTICALL / BUTTONS / ANTIDELETE ---
        if (['anticall', 'buttons', 'antidelete'].includes(cmd)) {
            const opt = (args[0] || '').toLowerCase();
            if (!['on', 'off'].includes(opt)) {
                return m.reply(`⚙️ *${cmd.toUpperCase()}:* ${getConfig(cmd, 'off').toUpperCase()}\nUse \`${prefix}${cmd} on\` or \`${prefix}${cmd} off\`.`);
            }
            const val = cmd === 'buttons' ? (opt === 'on' ? 'true' : 'false')
                : (cmd === 'antidelete' ? (opt === 'on' ? 'true' : 'false') : opt);
            setConfig(cmd, val);
            return m.reply(`✅ *${cmd.toUpperCase()}* is now *${opt.toUpperCase()}*.`);
        }

        // --- BLOCK / UNBLOCK ---
        if (cmd === 'block' || cmd === 'unblock') {
            const target = getTargetJid(m, args);
            if (!target) return m.reply(`❌ Reply to a user, @mention them, or pass a number.`);
            await sock.updateBlockStatus(target, cmd);
            return m.reply(`✅ User \`${cleanId(target)}\` has been *${cmd}ed*.`);
        }

        // --- SETPP (Bot Profile Picture) ---
        if (cmd === 'setpp') {
            const isDirectImg = m.type === 'imageMessage';
            const isQuotedImg = m.quoted?.type === 'imageMessage';
            if (!isDirectImg && !isQuotedImg) {
                return m.reply(`❌ Reply to an image with \`${prefix}setpp\`.`);
            }
            const imgBuf = isDirectImg ? await m.download() : await m.quoted.download();
            await sock.updateProfilePicture(toPnJid(sock.user?.id), imgBuf);
            return m.reply('✅ Bot profile picture updated.');
        }

        // --- BROADCAST TO ALL GROUPS (Anti-Ban Paced) ---
        if (['bc', 'broadcast'].includes(cmd)) {
            if (!text) return m.reply(`❌ Usage: \`${prefix}bc Your announcement here\``);
            const groupsObj = await sock.groupFetchAllParticipating();
            const groupJids = Object.keys(groupsObj || {});
            if (!groupJids.length) return m.reply('❌ Bot is not in any groups.');

            await m.reply(`📢 Broadcasting to *${groupJids.length}* groups (paced to protect your account)...`);
            let sent = 0;

            for (const gid of groupJids) {
                try {
                    await sock.sendMessage(gid, {
                        text: `📢 *${botName} BROADCAST*\n\n${text}`
                    });
                    sent++;
                    // Anti-ban randomized delay (1.5s - 2.5s)
                    await new Promise(r => setTimeout(r, 1500 + Math.floor(Math.random() * 1000)));
                } catch (_) {}
            }
            return m.reply(`✅ Broadcast finished: delivered to *${sent}/${groupJids.length}* groups.`);
        }

        // --- UPDATE (Safe Git Pull OTA) ---
        if (cmd === 'update') {
            await m.reply('🔄 Checking GitHub for updates...');
            exec('git pull --no-rebase', { cwd: process.cwd(), timeout: 25000 }, async (err, stdout, stderr) => {
                if (err) {
                    return m.reply(`❌ Update failed:\n\`${(stderr || err.message).slice(0, 300)}\``);
                }
                const out = (stdout || '').trim();
                if (/already up to date/i.test(out)) {
                    return m.reply('✅ *TECHBROS-MD* is already up to date.');
                }
                await m.reply(`✅ *Update pulled:*\n\`\`\`\n${out.slice(0, 600)}\n\`\`\`\nRun \`${prefix}restart\` to apply.`);
            });
            return;
        }

        // --- RESTART / REBOOT ---
        if (['restart', 'reboot'].includes(cmd)) {
            await m.reply('🔄 Restarting *TECHBROS-MD*... back in a few seconds.');
            setTimeout(() => process.exit(0), 1000);
        }
    }
};
