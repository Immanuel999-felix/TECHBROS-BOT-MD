const db = require('../../database');

let configSettings = {};
try { configSettings = require('../../config/settings'); } catch (_) {}

let sendInteractiveMessage = null;
try { ({ sendInteractiveMessage } = require('gifted-btns')); } catch (_) {}

// Stores the exact dynamic list shown to each user so number/button replies always match
const activeMenus = new Map();
const MENU_TTL = 2 * 60 * 1000;

// Keys that should never be treated as ON/OFF toggles
const IGNORED_KEYS = new Set([
    'prefix', 'botName', 'owner', 'owners', 'ownerNumber',
    'pairingNumber', 'sessionId', 'timezone', 'footer'
]);

function isBooleanLike(val) {
    if (typeof val === 'boolean') return true;
    const s = String(val ?? '').trim().toLowerCase();
    return ['true', 'false', 'on', 'off', 'yes', 'no'].includes(s);
}

function toBool(val) {
    if (typeof val === 'boolean') return val;
    return ['true', 'on', '1', 'yes'].includes(String(val ?? '').trim().toLowerCase());
}

// Turns "antiDelete" or "auto_status_view" -> "Anti Delete" / "Auto Status View"
function formatLabel(key) {
    return String(key)
        .replace(/[_-]+/g, ' ')
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .replace(/\b\w/g, (c) => c.toUpperCase())
        .trim();
}

/**
 * Dynamically collects all toggleable settings from DB + config/settings.js
 */
async function loadDynamicSettings() {
    const merged = new Map();

    // 1. Pull defaults from config/settings.js
    if (configSettings && typeof configSettings === 'object') {
        for (const [k, v] of Object.entries(configSettings)) {
            if (!IGNORED_KEYS.has(k) && isBooleanLike(v)) {
                merged.set(k, toBool(v));
            }
        }
    }

    // 2. Pull live settings from your database (supports common method names)
    let dbEntries = null;
    try {
        if (typeof db?.getAllSettings === 'function') dbEntries = await db.getAllSettings();
        else if (typeof db?.allSettings === 'function') dbEntries = await db.allSettings();
        else if (typeof db?.listSettings === 'function') dbEntries = await db.listSettings();
    } catch (_) {}

    if (dbEntries) {
        const pairs = Array.isArray(dbEntries)
            ? dbEntries.map((row) => [row.key || row.name, row.value])
            : Object.entries(dbEntries);

        for (const [k, v] of pairs) {
            if (k && !IGNORED_KEYS.has(k) && isBooleanLike(v)) {
                merged.set(k, toBool(v));
            }
        }
    }

    // 3. Re-check each key against db.getSetting for the freshest value
    const list = [];
    for (const [key, fallbackVal] of merged.entries()) {
        let currentVal = fallbackVal;
        if (typeof db?.getSetting === 'function') {
            try {
                const live = await db.getSetting(key, fallbackVal);
                if (isBooleanLike(live)) currentVal = toBool(live);
            } catch (_) {}
        }
        list.push({
            key,
            label: formatLabel(key),
            value: currentVal
        });
    }

    // Keep alphabetical order so numbers stay consistent
    return list.sort((a, b) => a.label.localeCompare(b.label));
}

async function sendSettingsMenu(sock, m, prefix = '.') {
    const items = await loadDynamicSettings();

    if (!items.length) {
        return sock.sendMessage(
            m.chat,
            { text: '⚙️ *No toggleable settings found in database or config/settings.js.*' },
            { quoted: m.raw }
        );
    }

    const lines = [];
    const rows = [];

    items.forEach((item, i) => {
        const num = i + 1;
        const status = item.value ? '✅ ON' : '❌ OFF';
        lines.push(`*${num}.* *${item.label}:* ${status}`);
        rows.push({
            title: `${num}. ${item.label}`,
            description: `Status: ${status} — Tap to toggle`,
            id: `${prefix}settings ${item.key}`
        });
    });

    const sessionKey = `${m.chat}:${m.sender}`;
    activeMenus.set(sessionKey, {
        keys: items.map((i) => i.key),
        expiresAt: Date.now() + MENU_TTL
    });

    const bodyText =
        `⚙️ *TECHBROS-MD SETTINGS*\n\n` +
        `${lines.join('\n')}\n\n` +
        `_Tap the button below or reply with a number (1-${items.length})_`;

    if (typeof sendInteractiveMessage === 'function') {
        try {
            await sendInteractiveMessage(sock, m.chat, {
                text: bodyText,
                footer: 'TECHBROS-MD Control Panel ❄️',
                interactiveButtons: [
                    {
                        name: 'single_select',
                        buttonParamsJson: JSON.stringify({
                            title: '⚙️ Select Setting',
                            sections: [
                                {
                                    title: 'Bot Features',
                                    rows
                                }
                            ]
                        })
                    }
                ]
            });
            return;
        } catch (err) {
            console.error('[SETTINGS BTN ERROR]:', err.message);
        }
    }

    // Fallback to clean numbered text if buttons fail
    await sock.sendMessage(m.chat, { text: bodyText }, { quoted: m.raw });
}

async function toggleKey(sock, m, key, prefix = '.') {
    const items = await loadDynamicSettings();
    const target = items.find((i) => i.key.toLowerCase() === String(key).toLowerCase());
    if (!target) return false;

    const next = !target.value;
    if (typeof db?.setSetting === 'function') {
        await db.setSetting(target.key, next);
    }
    if (configSettings && target.key in configSettings) {
        configSettings[target.key] = next;
    }

    await sock.sendMessage(
        m.chat,
        { text: `⚙️ *${target.label}* is now *${next ? '✅ ON' : '❌ OFF'}*.` },
        { quoted: m.raw }
    );

    await sendSettingsMenu(sock, m, prefix);
    return true;
}

/**
 * Called from message.handler.js BEFORE the prefix check
 * so plain number replies ("1", "2", etc.) work without a dot.
 */
async function handleSettingsReply(sock, m, prefix = '.') {
    const text = String(m.body || '').trim();
    if (!/^\d+$/.test(text)) return false;

    const sessionKey = `${m.chat}:${m.sender}`;
    const session = activeMenus.get(sessionKey);
    if (!session) return false;

    if (Date.now() > session.expiresAt) {
        activeMenus.delete(sessionKey);
        return false;
    }

    const idx = parseInt(text, 10) - 1;
    const key = session.keys[idx];
    if (!key) return false;

    await toggleKey(sock, m, key, prefix);
    return true;
}

module.exports = {
    name: 'settings',
    aliases: ['set', 'config'],
    category: 'system',
    ownerOnly: true,
    description: 'Dynamic interactive bot settings menu (buttons + numbers)',
    handleSettingsReply,
    async execute(sock, m, args) {
        const prefix = process.env.PREFIX || '.';

        if (args[0]) {
            if (/^\d+$/.test(args[0])) {
                const items = await loadDynamicSettings();
                const item = items[parseInt(args[0], 10) - 1];
                if (item) return toggleKey(sock, m, item.key, prefix);
            } else {
                const toggled = await toggleKey(sock, m, args[0], prefix);
                if (toggled) return;
            }
        }

        return sendSettingsMenu(sock, m, prefix);
    }
};
