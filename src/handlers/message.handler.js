const fs = require('fs');
const path = require('path');
const {
    downloadContentFromMessage,
    getContentType
} = require('@whiskeysockets/baileys');

const { learnFromMessage, isOwner, isGroup } = require('../utils/jid');
const { extractButtonId } = require('../utils/buttons');

let handleGroupProtection = async () => false;
try {
    ({ handleGroupProtection } = require('../commands/group/group'));
} catch (_) {}

// Fallback auto-loader in case src/index.js doesn't pass `commands` into socket.js
let fallbackCommands = null;

function loadCommandsFallback() {
    if (fallbackCommands) return fallbackCommands;
    fallbackCommands = new Map();

    const commandsDir = path.join(process.cwd(), 'src', 'commands');
    if (!fs.existsSync(commandsDir)) return fallbackCommands;

    const scan = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const fullPath = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                scan(fullPath);
            } else if (entry.isFile() && entry.name.endsWith('.js')) {
                try {
                    const cmd = require(fullPath);
                    if (cmd?.name && typeof (cmd.execute || cmd.run) === 'function') {
                        fallbackCommands.set(cmd.name.toLowerCase(), cmd);
                    }
                } catch (err) {
                    console.error(`[LOADER] Skipped ${entry.name}: ${err.message}`);
                }
            }
        }
    };

    scan(commandsDir);
    console.log(`📦 [HANDLER] Auto-linked ${fallbackCommands.size} commands.`);
    return fallbackCommands;
}

function unwrapMessage(msg = {}) {
    let inner = msg;
    if (inner.ephemeralMessage?.message) inner = inner.ephemeralMessage.message;
    if (inner.viewOnceMessage?.message) inner = inner.viewOnceMessage.message;
    if (inner.viewOnceMessageV2?.message) inner = inner.viewOnceMessageV2.message;
    if (inner.documentWithCaptionMessage?.message) inner = inner.documentWithCaptionMessage.message;
    return inner;
}

async function downloadStream(mediaMsg, mediaType) {
    const typeMap = {
        imageMessage: 'image',
        videoMessage: 'video',
        audioMessage: 'audio',
        stickerMessage: 'sticker',
        documentMessage: 'document'
    };
    const kind = typeMap[mediaType];
    if (!kind || !mediaMsg) throw new Error('Unsupported media type');

    const stream = await downloadContentFromMessage(mediaMsg, kind);
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    return Buffer.concat(chunks);
}

function serializeMessage(sock, rawMsg) {
    const content = unwrapMessage(rawMsg.message);
    const type = getContentType(content) || '';
    const msg = content[type] || {};
    const chat = rawMsg.key.remoteJid;
    const sender = rawMsg.key.fromMe
        ? (sock.user?.id || chat)
        : (isGroup(chat) ? (rawMsg.key.participant || rawMsg.participant || chat) : chat);

    const text =
        (type === 'conversation' ? content.conversation : '') ||
        msg?.text ||
        msg?.caption ||
        extractButtonId(content) ||
        '';

    const contextInfo = msg?.contextInfo || {};
    let quoted = null;

    if (contextInfo.quotedMessage) {
        const qContent = unwrapMessage(contextInfo.quotedMessage);
        const qType = getContentType(qContent) || '';
        const qMsg = qContent[qType] || {};
        const qSender = contextInfo.participant || chat;
        const qKey = {
            remoteJid: chat,
            fromMe: qSender === sock.user?.id,
            id: contextInfo.stanzaId,
            participant: isGroup(chat) ? qSender : undefined
        };

        quoted = {
            type: qType,
            msg: qMsg,
            message: qContent,
            key: qKey,
            id: contextInfo.stanzaId,
            sender: qSender,
            text: (qType === 'conversation' ? qContent.conversation : '') || qMsg?.text || qMsg?.caption || '',
            download: () => downloadStream(qMsg, qType)
        };
    }

    return {
        raw: rawMsg,
        key: rawMsg.key,
        id: rawMsg.key.id,
        chat,
        from: chat,
        sender,
        pushName: rawMsg.pushName || '',
        isGroup: isGroup(chat),
        type,
        msg,
        message: content,
        text,
        body: text,
        mentionedJid: contextInfo.mentionedJid || [],
        quoted,
        download: () => downloadStream(msg, type),
        reply: (replyText) => sock.sendMessage(chat, { text: String(replyText) }, { quoted: rawMsg })
    };
}

function findCommand(commands, name) {
    const registry = (commands && (commands.size > 0 || Object.keys(commands).length > 0))
        ? commands
        : loadCommandsFallback();

    if (registry instanceof Map) {
        if (registry.has(name)) return registry.get(name);
        for (const cmd of registry.values()) {
            if (Array.isArray(cmd.aliases) && cmd.aliases.map(a => a.toLowerCase()).includes(name)) {
                return cmd;
            }
        }
        return null;
    }

    return registry[name] || Object.values(registry).find(c => c?.aliases?.includes(name)) || null;
}

async function handleMessage(sock, rawMsg, commands) {
    // 1. Skip old offline backlog messages
    const msgTime = Number(rawMsg.messageTimestamp || 0);
    if (sock.bootTime && msgTime > 0 && msgTime < sock.bootTime - 5) return;

    // 2. Passive LID <-> Phone learning
    learnFromMessage(rawMsg);

    // 3. Serialize message (includes button tap extraction)
    const m = serializeMessage(sock, rawMsg);

    // 4. Real-time Group Anti-Link protection
    if (await handleGroupProtection(sock, m)) return;

    // 5. Prefix & Command check
    const prefix = process.env.PREFIX || '.';
    const body = (m.body || '').trim();
    if (!body.startsWith(prefix)) return;

    const parts = body.slice(prefix.length).trim().split(/\s+/);
    const cmdName = (parts.shift() || '').toLowerCase();
    if (!cmdName) return;

    const command = findCommand(commands, cmdName);
    if (!command) return;

    // 6. Dynamic Private/Public mode check
    const mode = (process.env.MODE || 'public').toLowerCase();
    if (mode === 'private') {
        const owner = await isOwner(sock, m.sender, m.key.fromMe);
        if (!owner) return;
    }

    // 7. Execute command safely
    console.log(`⚡ [CMD] ${prefix}${cmdName} from ${m.sender}`);
    try {
        const runner = command.execute || command.run;
        await runner(sock, m, parts);
    } catch (err) {
        console.error(`[CMD ${cmdName} ERROR]:`, err);
        await m.reply(`❌ Command error: ${err.message.split('\n')[0]}`).catch(() => {});
    }
}

module.exports = { handleMessage, serializeMessage, loadCommandsFallback };
