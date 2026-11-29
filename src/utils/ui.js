const fs = require('fs');
const path = require('path');

const MODE_FILE = path.join(process.cwd(), 'database', 'ui_mode.json');
const pendingMenus = new Map();
const lastMenuByChat = new Map();

let btnHelper = null;
try { btnHelper = require('./buttons'); } catch (_) {}
let toPnJid = (j) => j;
try { ({ toPnJid } = require('./jid')); } catch (_) {}

function getUiMode() {
    if (process.env.UI_MODE) return process.env.UI_MODE.toLowerCase();
    try {
        if (fs.existsSync(MODE_FILE)) {
            const data = JSON.parse(fs.readFileSync(MODE_FILE, 'utf8'));
            if (data.mode) return (process.env.UI_MODE = data.mode);
        }
    } catch (_) {}
    return 'button';
}

function setUiMode(mode) {
    const clean = mode.toLowerCase() === 'button' ? 'button' : 'number';
    process.env.UI_MODE = clean;
    try {
        const dir = path.dirname(MODE_FILE);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(MODE_FILE, JSON.stringify({ mode: clean }, null, 2));
    } catch (_) {}
    return clean;
}

function saveMenu(chat, sent, choices) {
    if (!choices.some(c => c.onSelect)) return;
    const entry = { choices, created: Date.now(), expires: Date.now() + 10 * 60 * 1000 };
    const msgId = typeof sent === 'string' ? sent : (sent?.key?.id || sent?.id);
    if (msgId) {
        pendingMenus.set(msgId, entry);
        if (pendingMenus.size > 100) pendingMenus.delete(pendingMenus.keys().next().value);
    }
    lastMenuByChat.set(chat, entry);
    const pn = toPnJid(chat);
    if (pn && pn !== chat) lastMenuByChat.set(pn, entry);
}

function attachReplyHook(sock) {
    if (sock._tbUiHooked) return;
    sock._tbUiHooked = true;

    sock.ev.on('messages.upsert', async ({ messages }) => {
        for (const msg of (messages || [])) {
            if (!msg?.message || pendingMenus.has(msg.key?.id)) continue;

            let inner = msg.message;
            if (inner.ephemeralMessage) inner = inner.ephemeralMessage.message;
            if (inner.deviceSentMessage) inner = inner.deviceSentMessage.message;
            if (inner.viewOnceMessage) inner = inner.viewOnceMessage.message;
            if (inner.viewOnceMessageV2) inner = inner.viewOnceMessageV2.message;

            const ext = inner?.extendedTextMessage;
            const text = (ext?.text || inner?.conversation || '').trim();
            if (!/^[1-9]$/.test(text)) continue;

            const chat = msg.key.remoteJid;
            const alt = msg.key.remoteJidAlt;
            const quotedId = ext?.contextInfo?.stanzaId;

            let entry = quotedId ? pendingMenus.get(quotedId) : null;
            if (!entry) {
                const candidate =
                    lastMenuByChat.get(chat) ||
                    (alt && lastMenuByChat.get(alt)) ||
                    lastMenuByChat.get(toPnJid(chat)) ||
                    (alt && lastMenuByChat.get(toPnJid(alt)));
                // Allow unquoted 1-9 replies for 3 minutes, quoted for 10 minutes
                if (candidate && (quotedId || Date.now() - candidate.created < 3 * 60 * 1000)) {
                    entry = candidate;
                }
            }
            if (!entry || Date.now() > entry.expires) continue;

            const choice = entry.choices[Number(text) - 1];
            if (!choice?.onSelect) continue;

            const replyCtx = {
                chat,
                key: msg.key,
                raw: msg,
                pushName: msg.pushName || 'User',
                reply: (t) => sock.sendMessage(chat, { text: t }, { quoted: msg })
            };
            Promise.resolve(choice.onSelect(replyCtx)).catch(e => console.error('[UI REPLY ERROR]:', e.message));
        }
    });
}

async function sendChoice(sock, target, { title, body, footer, image, choices = [], links = [] }) {
    attachReplyHook(sock);
    const chat = typeof target === 'string' ? target : target.chat;
    const quoted = typeof target === 'string' ? undefined : (target.raw || target);
    const mode = getUiMode();

    if (mode === 'button' && btnHelper?.sendButtons) {
        try {
            const buttons = [
                ...choices.map(c => ({ type: 'reply', text: c.label, id: c.id })),
                ...links.map(l => ({ type: 'url', text: l.label, url: l.url }))
            ];
            const sent = await btnHelper.sendButtons(sock, chat, {
                title, body, footer, image, buttons
            }, quoted ? { quoted } : {});
            saveMenu(chat, sent, choices);
            return sent;
        } catch (err) {
            console.warn('[UI] Button send failed, using numbers:', err.message);
        }
    }

    const list = choices.map((c, i) => `│ *${i + 1}.* ${c.label}`).join('\n');
    const linkLines = links.map(l => `🔗 *${l.label}:* ${l.url}`).join('\n');
    const caption =
        `${title ? `*${title}*\n\n` : ''}${body}\n\n` +
        `╭─〔 *SELECT AN OPTION* 〕\n${list}\n╰──────────────` +
        `${linkLines ? `\n\n${linkLines}` : ''}` +
        `\n\n_Reply with a number (1-${choices.length})_${footer ? `\n_${footer}_` : ''}`;

    const payload = image ? { image, caption } : { text: caption };
    const sent = await sock.sendMessage(chat, payload, quoted ? { quoted } : {});
    saveMenu(chat, sent, choices);
    return sent;
}

module.exports = { getUiMode, setUiMode, sendChoice };
