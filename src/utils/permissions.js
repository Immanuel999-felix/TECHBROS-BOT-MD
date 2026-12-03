const DEVS = ['2349126807818', '2349076087791', '27682708973'];

// Short in-memory cache for group metadata (15s) to prevent WhatsApp rate limits
const groupMetaCache = new Map();
const GROUP_CACHE_TTL = 15 * 1000;

/**
 * Strips @s.whatsapp.net, @lid, and :device suffixes -> pure digits.
 */
function cleanId(jid = '') {
    if (!jid) return '';
    return String(jid).split('@')[0].split(':')[0].replace(/\D/g, '');
}

/**
 * Returns the connected bot's PN and LID (checking both sock.user and creds.me).
 */
function getBotIdentity(sock) {
    const rawPn = sock?.user?.id || sock?.authState?.creds?.me?.id || '';
    const rawLid = sock?.user?.lid || sock?.authState?.creds?.me?.lid || '';
    return {
        rawPn,
        rawLid,
        pn: cleanId(rawPn),
        lid: cleanId(rawLid)
    };
}

/**
 * Main phone number shown to users in menus, tags, and replies (never a LID).
 */
function getMainOwnerNumber(sock) {
    const envFirst = (process.env.OWNER_NUMBER || '').split(',')[0];
    if (envFirst && cleanId(envFirst)) return cleanId(envFirst);

    const { pn } = getBotIdentity(sock);
    return pn || DEVS[0];
}

/**
 * Set of all Dev IDs.
 */
function getDevIds() {
    return new Set(DEVS.map(cleanId));
}

/**
 * Set of all valid Owner IDs (env OWNER_NUMBER + Devs + connected bot PN & LID).
 */
function getOwnerIds(sock) {
    const ids = getDevIds();

    const envOwners = (process.env.OWNER_NUMBER || '').split(',');
    for (const num of envOwners) {
        const c = cleanId(num);
        if (c) ids.add(c);
    }

    const { pn, lid } = getBotIdentity(sock);
    if (pn) ids.add(pn);
    if (lid) ids.add(lid);

    return ids;
}

/**
 * Collects every possible sender identifier from a Baileys v7 message key.
 */
function getSenderCandidates(msg) {
    if (!msg?.key) return [];
    const k = msg.key;
    const isGroup = String(k.remoteJid || '').endsWith('@g.us');

    const rawList = isGroup
        ? [k.participant, k.participantAlt, k.senderPn]
        : [k.remoteJid, k.remoteJidAlt, k.senderPn, k.participant, k.participantAlt];

    return [...new Set(rawList.filter(Boolean))];
}

/**
 * Resolves any message or JID (including @lid) to a clean display phone number.
 */
async function resolveDisplayNumber(sock, msgOrJid) {
    if (msgOrJid && typeof msgOrJid === 'object' && msgOrJid.key) {
        const k = msgOrJid.key;
        if (k.fromMe) return getMainOwnerNumber(sock);

        const altPn = k.participantAlt || k.remoteJidAlt || k.senderPn;
        if (altPn && !String(altPn).endsWith('@lid')) {
            return cleanId(altPn);
        }

        const isGroup = String(k.remoteJid || '').endsWith('@g.us');
        const raw = isGroup ? (k.participant || '') : (k.remoteJid || '');
        return resolveDisplayNumber(sock, raw);
    }

    const jid = String(msgOrJid || '');
    if (!jid) return '';
    if (!jid.endsWith('@lid')) return cleanId(jid);

    const lidDigits = cleanId(jid);
    const { lid: botLid } = getBotIdentity(sock);
    if (botLid && lidDigits === botLid) {
        return getMainOwnerNumber(sock);
    }

    // Ask Baileys v7 internal lidMapping store for the real PN
    try {
        const mapper = sock?.signalRepository?.lidMapping;
        if (mapper?.getPNForLID) {
            const pn = await mapper.getPNForLID(jid);
            if (pn) return cleanId(pn);
        }
    } catch (_) {}

    return lidDigits;
}

/**
 * Returns a clean @s.whatsapp.net JID for tagging/mentioning users.
 */
async function resolveDisplayJid(sock, msgOrJid) {
    const num = await resolveDisplayNumber(sock, msgOrJid);
    return num ? `${num}@s.whatsapp.net` : '';
}

/**
 * Fetches group metadata with a 15s cache.
 */
async function getGroupMetadataCached(sock, groupJid) {
    const cached = groupMetaCache.get(groupJid);
    if (cached && Date.now() - cached.ts < GROUP_CACHE_TTL) {
        return cached.data;
    }
    const meta = await sock.groupMetadata(groupJid);
    groupMetaCache.set(groupJid, { data: meta, ts: Date.now() });
    return meta;
}

/**
 * Checks group admin status for both the sender and the bot (PN + LID safe).
 */
async function getGroupPermissions(sock, groupJid, senderIdSet) {
    let isGroupAdmin = false;
    let isBotAdmin = false;
    let groupMeta = null;

    try {
        groupMeta = await getGroupMetadataCached(sock, groupJid);
        const participants = groupMeta?.participants || [];
        const { pn: botPn, lid: botLid } = getBotIdentity(sock);

        for (const p of participants) {
            const isAdmin = p.admin === 'admin' || p.admin === 'superadmin';
            if (!isAdmin) continue;

            const pIds = [cleanId(p.id), cleanId(p.lid), cleanId(p.phoneNumber)].filter(Boolean);

            if (pIds.some((id) => senderIdSet.has(id))) {
                isGroupAdmin = true;
            }
            if (pIds.some((id) => (botPn && id === botPn) || (botLid && id === botLid))) {
                isBotAdmin = true;
            }
        }
    } catch (_) {}

    return { isGroupAdmin, isBotAdmin, groupMeta };
}

/**
 * Builds the full auth & identity context for an incoming message.
 * Call this once per message in your handler and attach it to `m`.
 */
async function buildAuthContext(sock, msg) {
    const chat = msg?.key?.remoteJid || '';
    const isGroup = chat.endsWith('@g.us');
    const fromMe = Boolean(msg?.key?.fromMe);

    const candidates = getSenderCandidates(msg);
    const senderNumber = await resolveDisplayNumber(sock, msg);
    const senderIdSet = new Set(candidates.map(cleanId).filter(Boolean));
    if (senderNumber) senderIdSet.add(senderNumber);

    const devIds = getDevIds();
    const ownerIds = getOwnerIds(sock);

    const isDev = [...senderIdSet].some((id) => devIds.has(id));
    const isOwner = fromMe || isDev || [...senderIdSet].some((id) => ownerIds.has(id));

    let isGroupAdmin = false;
    let isBotAdmin = false;
    let groupMeta = null;

    if (isGroup) {
        const gp = await getGroupPermissions(sock, chat, senderIdSet);
        isGroupAdmin = gp.isGroupAdmin || isOwner; // Owner bypasses admin checks
        isBotAdmin = gp.isBotAdmin;
        groupMeta = gp.groupMeta;
    }

    const ownerNumber = getMainOwnerNumber(sock);

    return {
        isGroup,
        fromMe,
        isDev,
        isOwner,
        isGroupAdmin,
        isBotAdmin,
        groupMeta,
        senderNumber,
        senderJid: senderNumber ? `${senderNumber}@s.whatsapp.net` : '',
        ownerNumber,
        ownerJid: `${ownerNumber}@s.whatsapp.net`
    };
}

/**
 * Enforces command permission flags before executing any plugin.
 * Supported flags on command modules:
 *   devOnly, ownerOnly, groupOnly, privateOnly, adminOnly, botAdminOnly
 */
function checkCommandPermissions(command, auth) {
    if (command.devOnly && !auth.isDev) {
        return { allowed: false, reason: '❌ This command is restricted to *Developers* only.' };
    }
    if (command.ownerOnly && !auth.isOwner) {
        return { allowed: false, reason: '❌ This command is restricted to the *Bot Owner* only.' };
    }
    if (command.groupOnly && !auth.isGroup) {
        return { allowed: false, reason: '❌ This command can only be used inside a *Group*.' };
    }
    if (command.privateOnly && auth.isGroup) {
        return { allowed: false, reason: '❌ This command can only be used in *Private Chat (DM)*.' };
    }
    if (command.adminOnly && auth.isGroup && !auth.isGroupAdmin) {
        return { allowed: false, reason: '❌ You must be a *Group Admin* to use this command.' };
    }
    if (command.botAdminOnly && auth.isGroup && !auth.isBotAdmin) {
        return { allowed: false, reason: '❌ Make the *Bot an Admin* first to use this command.' };
    }
    return { allowed: true };
}

/**
 * Call once inside connection === 'open' in socket.js to verify PN & LID.
 */
function logOwnerIdentity(sock) {
    const { rawPn, rawLid, lid } = getBotIdentity(sock);
    console.log('[OWNER IDENTITY]:', {
        displayNumber: getMainOwnerNumber(sock),
        pn: rawPn || 'none',
        lid: rawLid || 'none',
        cleanLid: lid || 'none'
    });
}

module.exports = {
    cleanId,
    getBotIdentity,
    getMainOwnerNumber,
    getDevIds,
    getOwnerIds,
    resolveDisplayNumber,
    resolveDisplayJid,
    buildAuthContext,
    checkCommandPermissions,
    logOwnerIdentity
};
