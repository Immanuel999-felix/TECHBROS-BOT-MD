const {
    toPnJid,
    learnFromMessage,
    resolveToPn
} = require('../utils/jid');

const {
    cacheIncomingMessage,
    handleMessageRevoke,
    handleMessageEdit
} = require('./antidelete.handler');

let buildAuthContext = null;
let checkCommandPermissions = null;
try {
    ({ buildAuthContext, checkCommandPermissions } = require('../utils/permissions'));
} catch (_) {}

let getCommandFromLoader = null;
try { ({ getCommand: getCommandFromLoader } = require('../core/loader')); } catch (_) {}

let handleSettingsReply = null;
try { ({ handleSettingsReply } = require('../commands/system/settings')); } catch (_) {}

let db = null;
try { db = require('../database'); } catch (_) {}

function unwrapMessage(msg) {
    let m = msg;
    while (m && typeof m === 'object') {
        if (m.deviceSentMessage?.message) m = m.deviceSentMessage.message;
        else if (m.ephemeralMessage?.message) m = m.ephemeralMessage.message;
        else if (m.viewOnceMessage?.message) m = m.viewOnceMessage.message;
        else if (m.viewOnceMessageV2?.message) m = m.viewOnceMessageV2.message;
        else if (m.viewOnceMessageV2Extension?.message) m = m.viewOnceMessageV2Extension.message;
        else if (m.editedMessage?.message) m = m.editedMessage.message;
        else break;
    }
    return m || {};
}

function extractBody(rawMessage = {}) {
    const m = unwrapMessage(rawMessage);

    // Parse native flow / single_select button replies (e.g. gifted-btns)
    const paramsJson = m.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson;
    if (paramsJson) {
        try {
            const parsed = JSON.parse(paramsJson);
            if (parsed?.id) return String(parsed.id);
        } catch (_) {}
    }

    return (
        m.conversation ||
        m.extendedTextMessage?.text ||
        m.imageMessage?.caption ||
        m.videoMessage?.caption ||
        m.documentMessage?.caption ||
        m.buttonsResponseMessage?.selectedButtonId ||
        m.listResponseMessage?.singleSelectReply?.selectedRowId ||
        m.templateButtonReplyMessage?.selectedId ||
        ''
    );
}

function findContextInfo(msg, depth = 0) {
    if (!msg || typeof msg !== 'object' || depth > 6) return null;
    if (msg.contextInfo?.quotedMessage || msg.contextInfo?.stanzaId) return msg.contextInfo;
    for (const k of Object.keys(msg)) {
        if (k === 'quotedMessage') continue;
        const hit = findContextInfo(msg[k], depth + 1);
        if (hit) return hit;
    }
    return null;
}

function resolveOwnerFallback(sock, msg, resolvedSender) {
    if (msg.key?.fromMe) return true;

    const senderNum = String(resolvedSender || '').split(':')[0].split('@')[0].replace(/\D/g, '');
    if (!senderNum) return false;

    const botNum = String(toPnJid(sock.user?.id || '')).split(':')[0].split('@')[0].replace(/\D/g, '');
    const envOwners = [
        process.env.OWNERS || '',
        process.env.OWNER_NUMBER || '',
        process.env.PAIRING_NUMBER || '',
        process.env.PHONE_NUMBER || '',
        botNum
    ]
        .join(',')
        .split(',')
        .map((n) => n.replace(/\D/g, ''))
        .filter(Boolean);

    return envOwners.includes(senderNum);
}

function lookupCommand(commands, name) {
    if (!name) return null;

    if (commands && typeof commands.get === 'function') {
        const direct = commands.get(name);
        if (direct) return direct;
        for (const cmd of commands.values()) {
            if (Array.isArray(cmd?.aliases) && cmd.aliases.includes(name)) {
                return cmd;
            }
        }
    }

    if (typeof getCommandFromLoader === 'function') {
        return getCommandFromLoader(name);
    }

    return null;
}

async function handleMessage(sock, rawMsg, commands = new Map()) {
    if (!rawMsg?.message || !rawMsg?.key) return;
    const remoteJid = rawMsg.key.remoteJid || '';
    if (remoteJid === 'status@broadcast' || remoteJid.endsWith('@newsletter')) return;

    // Passively learn LID <-> real phone number from every incoming message
    learnFromMessage(rawMsg);

    // Handle Anti-Delete revokes and cache incoming messages
    const wasRevoke = await handleMessageRevoke(sock, rawMsg);
    if (wasRevoke) return;

    const wasEdit = await handleMessageEdit(sock, rawMsg);
    if (wasEdit) return;
    cacheIncomingMessage(rawMsg);

    const chat = remoteJid;
    const isGroup = chat.endsWith('@g.us');
    const unwrapped = unwrapMessage(rawMsg.message);
    const body = extractBody(unwrapped).trim();

    let prefix = process.env.PREFIX || '.';
    if (db?.getSetting) {
        try {
            const dbPrefix = await db.getSetting('prefix', prefix);
            if (dbPrefix) prefix = String(dbPrefix);
        } catch (_) {}
    }

    // Handle plain number replies ("1", "2", etc.) for active .settings menus
    if (handleSettingsReply && /^\d+$/.test(body)) {
        const rawSender = rawMsg.key.participantAlt || rawMsg.key.participant || rawMsg.key.remoteJidAlt || chat;
        const resolvedSender = await resolveToPn(sock, rawSender);
        const handled = await handleSettingsReply(
            sock,
            { chat, sender: resolvedSender, body, raw: rawMsg },
            prefix
        );
        if (handled) return;
    }

    if (!body || !body.startsWith(prefix)) return;

    const parts = body.slice(prefix.length).trim().split(/\s+/);
    const cmdName = (parts.shift() || '').toLowerCase();
    if (!cmdName) return;

    const command = lookupCommand(commands, cmdName);
    if (!command) return;

    const rawSender = rawMsg.key.participantAlt || rawMsg.key.participant || rawMsg.key.remoteJidAlt || chat;
    const resolvedSender = await resolveToPn(sock, rawSender);

    const auth = buildAuthContext
        ? await buildAuthContext(sock, rawMsg)
        : {
              fromMe: Boolean(rawMsg.key.fromMe),
              isOwner: resolveOwnerFallback(sock, rawMsg, resolvedSender),
              senderJid: resolvedSender
          };

    const ctxInfo = findContextInfo(unwrapped);
    const quotedMsg = ctxInfo?.quotedMessage || null;
    const quotedSender = quotedMsg
        ? await resolveToPn(sock, ctxInfo.participant || rawMsg.key.remoteJidAlt || chat)
        : '';

    const quoted = quotedMsg
        ? {
              key: {
                  remoteJid: chat,
                  id: ctxInfo.stanzaId,
                  participant: ctxInfo.participant
              },
              id: ctxInfo.stanzaId,
              sender: quotedSender,
              message: quotedMsg,
              text: extractBody(quotedMsg)
          }
        : null;

    const m = {
        ...auth,
        chat,
        isGroup,
        sender: resolvedSender || auth.senderJid,
        pushName: rawMsg.pushName || 'User',
        body,
        text: body,
        key: rawMsg.key,
        message: unwrapped,
        quoted,
        raw: rawMsg,
        react: (emoji) =>
            sock.sendMessage(chat, { react: { text: emoji, key: rawMsg.key } }),
        reply: (text) =>
            sock.sendMessage(chat, { text: String(text) }, { quoted: rawMsg })
    };

    if (checkCommandPermissions) {
        const perm = checkCommandPermissions(command, m);
        if (!perm.allowed) {
            if (perm.reason) await m.reply(perm.reason).catch(() => {});
            return;
        }
    } else if (command.ownerOnly && !m.isOwner) {
        return;
    }

    const runner = command.execute || command.run;
    if (typeof runner === 'function') {
        await runner(sock, m, parts);
    }
}

async function handleMessages(sock, upsert, commands = new Map()) {
    const messages = upsert?.messages || [];
    for (const rawMsg of messages) {
        await handleMessage(sock, rawMsg, commands);
    }
}

module.exports = { handleMessage, handleMessages };
