const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const dbDir = path.join(process.cwd(), 'database');
if (!fs.existsSync(dbDir)) fs.mkdirSync(dbDir, { recursive: true });

const db = new Database(path.join(dbDir, 'identity.db'));
db.pragma('journal_mode = WAL');

db.exec(`
    CREATE TABLE IF NOT EXISTS lid_map (
        lid TEXT PRIMARY KEY,
        pn TEXT NOT NULL,
        updated_at INTEGER DEFAULT (strftime('%s', 'now'))
    );
    CREATE INDEX IF NOT EXISTS idx_lid_map_pn ON lid_map(pn);
`);

const stmtUpsert = db.prepare(`
    INSERT INTO lid_map (lid, pn, updated_at)
    VALUES (?, ?, strftime('%s', 'now'))
    ON CONFLICT(lid) DO UPDATE SET pn = excluded.pn, updated_at = excluded.updated_at
`);
const stmtGetPn = db.prepare('SELECT pn FROM lid_map WHERE lid = ?');
const stmtGetLid = db.prepare('SELECT lid FROM lid_map WHERE pn = ?');

// --- Basic Type Checks ---
function cleanId(jid = '') {
    return String(jid).split(':')[0].split('@')[0].replace(/[^0-9]/g, '');
}

const isGroup = (jid = '') => String(jid).endsWith('@g.us');
const isLid = (jid = '') => String(jid).endsWith('@lid');
const isPn = (jid = '') => String(jid).endsWith('@s.whatsapp.net');

function toLidJid(id = '') {
    const clean = cleanId(id);
    return clean ? `${clean}@lid` : '';
}

/**
 * Safely converts a phone number or known LID to @s.whatsapp.net.
 * Never turns an unknown @lid into a fake @s.whatsapp.net number.
 */
function toPnJid(num = '') {
    if (!num) return '';
    if (isGroup(num)) return String(num);

    const clean = cleanId(num);
    if (!clean) return '';

    if (isLid(num)) {
        const cached = stmtGetPn.get(clean);
        return cached?.pn ? `${cached.pn}@s.whatsapp.net` : `${clean}@lid`;
    }

    return `${clean}@s.whatsapp.net`;
}

// --- Dynamic Mapping Storage ---
function saveMapping(lid, pn) {
    const cLid = cleanId(lid);
    const cPn = cleanId(pn);
    if (!cLid || !cPn || cLid === cPn) return;
    try {
        stmtUpsert.run(cLid, cPn);
    } catch (_) {}
}

/**
 * Passive learner: called on every incoming message & group fetch.
 * Automatically captures LID <-> Phone pairs from Baileys v7 metadata.
 */
function learnFromMessage(msg) {
    if (!msg?.key) return;
    const { remoteJid, remoteJidAlt, participant, participantAlt } = msg.key;

    if (remoteJid && remoteJidAlt) {
        if (isLid(remoteJid) && isPn(remoteJidAlt)) saveMapping(remoteJid, remoteJidAlt);
        else if (isPn(remoteJid) && isLid(remoteJidAlt)) saveMapping(remoteJidAlt, remoteJid);
    }

    if (participant && participantAlt) {
        if (isLid(participant) && isPn(participantAlt)) saveMapping(participant, participantAlt);
        else if (isPn(participant) && isLid(participantAlt)) saveMapping(participantAlt, participant);
    }
}

function learnFromGroupParticipants(participants = []) {
    for (const p of participants) {
        const lid = p.lid || (isLid(p.id) ? p.id : null);
        const pn = p.phoneNumber || (isPn(p.id) ? p.id : null);
        if (lid && pn) saveMapping(lid, pn);
    }
}

// --- Dynamic Resolvers ---
async function resolveToPn(sock, jid = '') {
    if (!jid) return '';
    if (isPn(jid)) return toPnJid(jid);
    if (!isLid(jid)) return jid;

    const cLid = cleanId(jid);

    // 1. Check local SQLite cache
    const cached = stmtGetPn.get(cLid);
    if (cached?.pn) return `${cached.pn}@s.whatsapp.net`;

    // 2. Check Baileys v7 native lidMapping store
    try {
        const mapped = await sock?.signalRepository?.lidMapping?.getPNForLID?.(jid);
        if (mapped) {
            saveMapping(jid, mapped);
            return `${cleanId(mapped)}@s.whatsapp.net`;
        }
    } catch (_) {}

    return jid; // Keep original @lid if unknown
}

async function resolveToLid(sock, jid = '') {
    if (!jid) return '';
    if (isLid(jid)) return toLidJid(jid);
    if (!isPn(jid)) return jid;

    const cPn = cleanId(jid);

    const cached = stmtGetLid.get(cPn);
    if (cached?.lid) return `${cached.lid}@lid`;

    try {
        const mapped = await sock?.signalRepository?.lidMapping?.getLIDForPN?.(jid);
        if (mapped) {
            saveMapping(mapped, jid);
            return `${cleanId(mapped)}@lid`;
        }
    } catch (_) {}

    return jid;
}

/**
 * Resolves any sender to a real @phone tag, or falls back to pushName
 * so a fake +86 LID is never displayed.
 */
async function resolveSender(sock, jid = '', altJid = '', pushName = '') {
    for (const candidate of [altJid, jid].filter(Boolean)) {
        const resolved = await resolveToPn(sock, candidate);
        if (isPn(resolved)) {
            if (isLid(jid)) saveMapping(jid, resolved);
            return {
                jid: resolved,
                label: `@${cleanId(resolved)}`,
                mentions: [resolved]
            };
        }
    }

    return {
        jid: jid || '',
        label: pushName || 'User',
        mentions: []
    };
}

/**
 * Compares any two JIDs/LIDs/phone numbers safely.
 */
async function isSameUser(sock, jidA, jidB) {
    if (!jidA || !jidB) return false;
    if (cleanId(jidA) === cleanId(jidB)) return true;

    const [pnA, pnB] = await Promise.all([
        resolveToPn(sock, jidA),
        resolveToPn(sock, jidB)
    ]);
    return cleanId(pnA) === cleanId(pnB);
}

/**
 * Dynamic Owner check — reads OWNERS from .env (zero hardcoded numbers).
 */
async function isOwner(sock, senderJid, fromMe = false) {
    if (fromMe) return true;
    const envOwners = (process.env.OWNERS || '')
        .split(',')
        .map(s => cleanId(s))
        .filter(Boolean);

    const resolvedPn = cleanId(await resolveToPn(sock, senderJid));
    const rawId = cleanId(senderJid);

    return envOwners.includes(resolvedPn) || envOwners.includes(rawId);
}

/**
 * Dynamic Group Role Resolver (learns group LIDs automatically too).
 */
async function getGroupRoles(sock, groupJid, senderJid) {
    const meta = await sock.groupMetadata(groupJid);
    const participants = meta.participants || [];
    learnFromGroupParticipants(participants);

    const botIds = new Set([
        cleanId(sock.user?.id),
        cleanId(sock.user?.lid)
    ].filter(Boolean));

    const senderPn = cleanId(await resolveToPn(sock, senderJid));
    const senderRaw = cleanId(senderJid);
    const isAdminFlag = (p) => p.admin === 'admin' || p.admin === 'superadmin';

    const matchParticipant = (p, targetIds) => {
        const ids = [cleanId(p.id), cleanId(p.lid), cleanId(p.phoneNumber)].filter(Boolean);
        return ids.some(id => targetIds.has(id));
    };

    const senderSet = new Set([senderRaw, senderPn].filter(Boolean));
    const senderObj = participants.find(p => matchParticipant(p, senderSet));
    const botObj = participants.find(p => matchParticipant(p, botIds));

    return {
        meta,
        participants,
        isSenderAdmin: Boolean(senderObj && isAdminFlag(senderObj)),
        isBotAdmin: Boolean(botObj && isAdminFlag(botObj))
    };
}

module.exports = {
    cleanId,
    isGroup,
    isLid,
    isPn,
    toPnJid,
    toLidJid,
    saveMapping,
    learnFromMessage,
    learnFromGroupParticipants,
    resolveToPn,
    resolveToLid,
    resolveSender,
    isSameUser,
    isOwner,
    getGroupRoles
};
