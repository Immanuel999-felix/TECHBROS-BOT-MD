const fs = require('fs');
const path = require('path');

const DB_PATH = path.join(process.cwd(), 'database', 'presence.json');

function ensureDb() {
    const dir = path.dirname(DB_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(DB_PATH)) {
        fs.writeFileSync(DB_PATH, JSON.stringify({ tracked: [], activity: {}, lidMap: {} }, null, 2));
    }
}

function loadStore() {
    ensureDb();
    try {
        const data = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
        return {
            tracked: Array.isArray(data.tracked) ? data.tracked : [],
            activity: data.activity || {},
            lidMap: data.lidMap || {}
        };
    } catch {
        return { tracked: [], activity: {}, lidMap: {} };
    }
}

function saveStore(store) {
    ensureDb();
    fs.writeFileSync(DB_PATH, JSON.stringify(store, null, 2));
}

let store = loadStore();

function normalizeJid(jid) {
    if (!jid || typeof jid !== 'string') return '';
    let clean = jid.trim();
    if (!clean.includes('@')) {
        const digits = clean.replace(/[^0-9]/g, '');
        return digits ? `${digits}@s.whatsapp.net` : '';
    }
    clean = clean.split(':')[0];
    if (clean.endsWith('@lid') && store.lidMap[clean]) {
        return store.lidMap[clean];
    }
    return clean;
}

function mapLid(lid, pnJid) {
    if (!lid || !pnJid) return;
    const cleanLid = lid.split(':')[0].trim();
    const cleanPn = pnJid.split(':')[0].trim();
    if (cleanLid.endsWith('@lid') && cleanPn.endsWith('@s.whatsapp.net')) {
        if (store.lidMap[cleanLid] !== cleanPn) {
            store.lidMap[cleanLid] = cleanPn;
            if (store.activity[cleanLid]) {
                const lidAct = store.activity[cleanLid];
                const pnAct = store.activity[cleanPn] || {};
                if (!pnAct.lastActive || (lidAct.lastActive && lidAct.lastActive > pnAct.lastActive)) {
                    store.activity[cleanPn] = lidAct;
                }
                delete store.activity[cleanLid];
            }
            saveStore(store);
        }
    }
}

async function trackJid(sock, jid) {
    const clean = normalizeJid(jid);
    if (!clean || clean.endsWith('@g.us') || clean === 'status@broadcast') return false;
    if (!store.tracked.includes(clean)) {
        store.tracked.push(clean);
        saveStore(store);
    }
    try {
        await sock.presenceSubscribe(clean);
    } catch {}
    return true;
}

function untrackJid(jid) {
    const clean = normalizeJid(jid);
    const idx = store.tracked.indexOf(clean);
    if (idx === -1) return false;
    store.tracked.splice(idx, 1);
    saveStore(store);
    return true;
}

function getAllTracked() {
    return [...store.tracked];
}

function recordActivity(jid, status = 'active', lastSeenMs = null, signal = 'presence') {
    const clean = normalizeJid(jid);
    if (!clean || clean.endsWith('@g.us') || clean === 'status@broadcast') return;

    const now = Date.now();
    const prev = store.activity[clean] || {};

    // Ignore startup "unavailable" packets with no timestamp
    if (
        signal === 'presence' &&
        status === 'unavailable' &&
        !lastSeenMs &&
        prev.status !== 'available' &&
        prev.status !== 'composing' &&
        prev.status !== 'recording'
    ) {
        return;
    }

    if (signal === 'delivered') {
        store.activity[clean] = { ...prev, lastDelivered: now, updatedAt: now };
        saveStore(store);
        return;
    }

    const isActivelyOnline = ['available', 'composing', 'recording', 'active'].includes(status);

    store.activity[clean] = {
        ...prev,
        status: signal === 'presence' ? status : 'messaged',
        lastSignal: signal,
        lastActive: status === 'unavailable' ? (lastSeenMs || now) : now,
        lastOnline: isActivelyOnline ? now : (prev.lastOnline || null),
        updatedAt: now
    };
    saveStore(store);
}

function getActivity(jid) {
    const clean = normalizeJid(jid);
    return {
        jid: clean,
        data: store.activity[clean] || null
    };
}

function attachPresenceTracker(sock) {
    sock.ev.on('connection.update', async ({ connection }) => {
        if (connection === 'open') {
            for (const jid of store.tracked) {
                try { await sock.presenceSubscribe(jid); } catch {}
            }
        }
    });

    sock.ev.on('presence.update', ({ id, presences }) => {
        for (const [participant, data] of Object.entries(presences || {})) {
            const target = participant || id;
            const lastSeenMs = data.lastSeen ? data.lastSeen * 1000 : null;
            recordActivity(target, data.lastKnownPresence || 'unavailable', lastSeenMs, 'presence');
        }
    });

    sock.ev.on('messages.upsert', ({ messages }) => {
        for (const m of messages) {
            if (!m.key || m.key.fromMe) continue;
            if (m.key.remoteJidAlt && m.key.remoteJid?.endsWith('@lid')) {
                mapLid(m.key.remoteJid, m.key.remoteJidAlt);
            }
            if (m.key.participantAlt && m.key.participant?.endsWith('@lid')) {
                mapLid(m.key.participant, m.key.participantAlt);
            }

            const remote = m.key.remoteJid;
            if (remote === 'status@broadcast') {
                recordActivity(m.key.participantAlt || m.key.participant, 'active', null, 'status_post');
            } else if (remote?.endsWith('@g.us')) {
                recordActivity(m.key.participantAlt || m.key.participant, 'active', null, 'group_msg');
            } else {
                recordActivity(m.key.remoteJidAlt || remote, 'active', null, 'message');
            }
        }
    });

    sock.ev.on('messages.reaction', (reactions) => {
        for (const r of reactions) {
            if (!r.key || r.key.fromMe) continue;
            const actor = r.key.participantAlt || r.key.participant || r.key.remoteJidAlt || r.key.remoteJid;
            recordActivity(actor, 'active', null, 'reaction');
        }
    });

    sock.ev.on('message-receipt.update', (updates) => {
        for (const u of updates) {
            const target = u.key?.participant || u.key?.remoteJid;
            if (!target || target === 'status@broadcast') continue;

            if (u.receipt?.readTimestamp) {
                recordActivity(target, 'active', u.receipt.readTimestamp * 1000, 'read_receipt');
            } else if (u.receipt?.playedTimestamp) {
                recordActivity(target, 'active', u.receipt.playedTimestamp * 1000, 'played_vn');
            } else if (u.receipt?.receiptTimestamp) {
                recordActivity(target, 'delivered', u.receipt.receiptTimestamp * 1000, 'delivered');
            }
        }
    });
}

module.exports = {
    attachPresenceTracker,
    trackJid,
    untrackJid,
    getAllTracked,
    recordActivity,
    getActivity,
    mapLid,
    normalizeJid
};
