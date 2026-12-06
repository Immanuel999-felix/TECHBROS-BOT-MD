const fs = require('fs');
const path = require('path');
const { sendChoice, getUiMode } = require('../../utils/ui');

let getBotBanner = () => undefined;
try { ({ getBotBanner } = require('../../utils/assets')); } catch (_) {}

const CMD_ROOT = path.join(__dirname, '..');
const HIDE = new Set(['dlpick', 'menucat']);

function scanCategories() {
    const map = {};
    const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) { walk(full); continue; }
            if (!entry.name.endsWith('.js')) continue;
            try {
                const mod = require(full);
                if (!mod?.name) continue;
                const cat = (mod.category || path.basename(dir) || 'general').toLowerCase();
                if (!map[cat]) map[cat] = new Set();
                if (!HIDE.has(mod.name)) map[cat].add(mod.name);
                for (const a of (mod.aliases || [])) {
                    if (!HIDE.has(a)) map[cat].add(a);
                }
            } catch (_) {}
        }
    };
    walk(CMD_ROOT);
    const out = {};
    for (const [k, v] of Object.entries(map)) out[k] = [...v].sort();
    return out;
}

function formatCategory(cat, cmds, prefix, botName) {
    const list = cmds.map(c => `│ ❄️ \`${prefix}${c}\``).join('\n');
    return `╭─〔 *${cat.toUpperCase()} MENU* 〕\n${list}\n╰──────────────${botName ? `\n_${botName}_` : ''}`;
}

function formatUptime() {
    const s = Math.floor(process.uptime());
    return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m ${s % 60}s`;
}

module.exports = {
    name: 'menu',
    aliases: ['help', 'list', 'allmenu'],
    category: 'general',
    description: 'Interactive category menu (Button & Number mode).',

    async execute(sock, m, args) {
        const prefix = process.env.PREFIX || '.';
        const botName = process.env.BOT_NAME || 'TECHBROS-MD ❄️';
        const mode = (process.env.MODE || 'public').toUpperCase();
        const chatJid = m.chat || m.key?.remoteJid;
        const quoted = m.raw || m;
        const cats = scanCategories();
        const catNames = Object.keys(cats).sort();
        const cmd = ((m.body || m.text || '').trim().split(/\s+/)[0] || '').slice(prefix.length).toLowerCase();
        const arg = (args[0] || '').toLowerCase();

        // .allmenu or .menu all -> rotates between 3D banners & animated techbros-intro.mp4 + menu audio
        if (cmd === 'allmenu' || arg === 'all') {
            const blocks = catNames.map(c => formatCategory(c, cats[c], prefix, '')).join('\n\n');
            const allText = `❄️ *${botName} — ALL COMMANDS*\n⏱️ Uptime: ${formatUptime()} | 🌐 Mode: ${mode}\n\n${blocks}\n\n_${botName}_`;

            if (sock.brand && chatJid) {
                return sock.brand.send(chatJid, allText, {
                    quoted,
                    mode: 'mixed',
                    withAudio: true,
                    ptt: true // set to false for normal music player instead of voice note
                });
            }
            return m.reply(allText);
        }

        if (arg && cats[arg]) {
            return m.reply(formatCategory(arg, cats[arg], prefix, botName));
        }

        const totalCmds = Object.values(cats).reduce((n, arr) => n + arr.length, 0);
        const body =
            `╭─〔 *SYSTEM INFO* 〕\n` +
            `│ 👤 *User:* ${m.pushName || 'Bro'}\n` +
            `│ ⚙️ *Prefix:* \`${prefix}\`  |  🌐 *Mode:* ${mode}\n` +
            `│ 🎛️ *UI:* ${getUiMode().toUpperCase()}  |  📦 *Cmds:* ${totalCmds}\n` +
            `│ ⏱️ *Uptime:* ${formatUptime()}\n` +
            `╰──────────────`;

        const choices = catNames.slice(0, 8).map(c => ({
            label: `${c.toUpperCase()} (${cats[c].length})`,
            id: `${prefix}menu ${c}`,
            onSelect: (r) => r.reply(formatCategory(c, cats[c], prefix, botName))
        }));

        choices.push({
            label: 'ALL COMMANDS',
            id: `${prefix}allmenu`,
            onSelect: (r) => {
                const blocks = catNames.map(c => formatCategory(c, cats[c], prefix, '')).join('\n\n');
                return r.reply(`❄️ *${botName} — ALL COMMANDS*\n\n${blocks}\n\n_${botName}_`);
            }
        });

        // Pull random 3D banner from TECHBROS-ASSETS (falls back to local assets.js if offline)
        const bannerImg = (await sock.brand?.getImage()) || getBotBanner();

        const sent = await sendChoice(sock, m, {
            title: botName,
            body,
            footer: `Switch UI: ${prefix}uimode button | number`,
            image: bannerImg,
            choices
        });

        // Drop menu.mp3 right after the menu card
        if (sock.brand && chatJid) {
            sock.brand.sendAudio(chatJid, { quoted, ptt: true }).catch(() => {});
        }

        return sent;
    }
};
