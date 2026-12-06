const fs = require('fs');
const path = require('path');
const pino = require('pino');
const NodeCache = require('node-cache');
const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestWaWebVersion,
    fetchLatestBaileysVersion,
    makeCacheableSignalKeyStore,
    Browsers
} = require('@whiskeysockets/baileys');

const { saveMapping } = require('../utils/jid');
const { sendStartupMessage } = require('../utils/startup');
const { attachVvCache } = require('../utils/vvCache');
const banner = require('../utils/banner');
const { handleMessage } = require('../handlers/message.handler');
const {
    handleMessageUpdates,
    getStoredMessage,
    cacheStatusMessage
} = require('../handlers/antidelete.handler');

// Prevent unhandled errors from silently crashing or freezing Node
if (!global.__techbrosErrorGuards) {
    global.__techbrosErrorGuards = true;
    process.on('uncaughtException', (err) => console.error('⚠️ [UNCAUGHT]:', err?.message || err));
    process.on('unhandledRejection', (err) => console.error('⚠️ [UNHANDLED]:', err?.message || err));
}

// =======================================================
// PROFILE: true = Browsers.android('Chrome') once registered (for .vv/.avo)
// Pairs as Ubuntu Chrome first so WhatsApp accepts the pairing code.
// =======================================================
const USE_ANDROID_PROFILE = true;

// Retry counter cache (prevents Baileys v7 from stalling on Signal key rotations)
const msgRetryCounterCache = new NodeCache({ stdTTL: 600, checkperiod: 120 });

// Group metadata cache (5 min TTL, avoids rate limits on busy group sends)
const groupCache = new NodeCache({ stdTTL: 5 * 60, checkperiod: 60, useClones: false });

// Silence noisy libsignal session rotation logs
const _origInfo = console.info;
console.info = (...args) => {
    const first = String(args[0] || '');
    if (first.startsWith('Closing session:') || first.startsWith('Decrypted message with closed session')) return;
    _origInfo(...args);
};

let handleGroupParticipants = async () => {};
try { ({ handleGroupParticipants } = require('../commands/group/group')); } catch (_) {}

let handleAntiCall = async () => {};
try { ({ handleAntiCall } = require('../commands/system/system')); } catch (_) {}

let qrcode = null;
try { qrcode = require('qrcode-terminal'); } catch (_) {}

let reconnectTimer = null;
let watchdogTimer = null;
let startupSent = false;
let activeSock = null;
let lastBadMacClean = 0;

function getPairingNumber() {
    let cfgNum = '';
    try {
        const cfg = require('../../config');
        cfgNum = cfg.PAIRING_NUMBER || cfg.PHONE_NUMBER || cfg.botNumber || '';
    } catch (_) {}

    const raw =
        process.env.PAIRING_NUMBER ||
        process.env.PHONE_NUMBER ||
        process.env.BOT_NUMBER ||
        process.env.NUMBER ||
        cfgNum ||
        '';

    const digits = String(raw).replace(/[^0-9]/g, '');
    if (digits.length === 11 && digits.startsWith('0')) {
        return '234' + digits.slice(1);
    }
    return digits;
}

function resolveSessionDir() {
    if (process.env.SESSION_DIR) {
        return path.resolve(process.cwd(), process.env.SESSION_DIR.trim());
    }

    const sid = String(process.env.SESSION_ID || '').trim();
    if (sid && /^[a-zA-Z0-9_-]{1,50}$/.test(sid)) {
        return path.resolve(process.cwd(), sid);
    }

    const root = process.cwd();
    const preferred = path.join(root, 'session_auth');
    if (fs.existsSync(path.join(preferred, 'creds.json'))) return preferred;

    const ignore = new Set(['node_modules', '.git', 'assets', 'src', 'database']);
    const scan = (dir, depth = 0) => {
        if (fs.existsSync(path.join(dir, 'creds.json'))) return dir;
        if (depth >= 2) return null;
        try {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                if (entry.isDirectory() && !ignore.has(entry.name)) {
                    const found = scan(path.join(dir, entry.name), depth + 1);
                    if (found) return found;
                }
            }
        } catch (_) {}
        return null;
    };

    return scan(root) || preferred;
}

// Removes corrupt sender-key / session files on Bad MAC WITHOUT touching creds.json
function cleanCorruptKeys(sessionDir) {
    const now = Date.now();
    if (now - lastBadMacClean < 30000) return;
    lastBadMacClean = now;

    try {
        let removed = 0;
        for (const file of fs.readdirSync(sessionDir)) {
            if (file === 'creds.json') continue;
            if (file.startsWith('sender-key-') || file.startsWith('session-')) {
                fs.unlinkSync(path.join(sessionDir, file));
                removed++;
            }
        }
        if (removed > 0) {
            console.log(`🧹 [SESSION] Cleared ${removed} stale key file(s) (creds.json preserved).`);
        }
    } catch (err) {
        console.error('[SESSION CLEAN ERROR]:', err.message);
    }
}

async function getLiveWaVersion() {
    const fetchers = [fetchLatestWaWebVersion, fetchLatestBaileysVersion].filter(
        (fn) => typeof fn === 'function'
    );
    for (const fetchFn of fetchers) {
        try {
            const latest = await Promise.race([
                fetchFn({}),
                new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 6000))
            ]);
            if (Array.isArray(latest?.version)) return latest.version;
        } catch (_) {}
    }
    return [2, 3000, 1057137051];
}

async function startSocket(commands = new Map()) {
    clearInterval(watchdogTimer);
    clearTimeout(reconnectTimer);

    if (activeSock) {
        try { activeSock.ev.removeAllListeners(); } catch (_) {}
        try { activeSock.ws?.close(); } catch (_) {}
        activeSock = null;
    }

    const sessionDir = resolveSessionDir();
    console.log(`🔌 [SOCKET] Initializing Baileys v7 (session: ${path.relative(process.cwd(), sessionDir) || 'session_auth'})...`);

    const { state, saveCreds } = await useMultiFileAuthState(sessionDir);
    const version = await getLiveWaVersion();
    console.log(`🌐 [SOCKET] WA Web version: ${version.join('.')}`);

    const logger = pino({ level: 'error' });

    // Pair with Ubuntu Chrome first; switch to Android Chrome once registered
    const isRegistered = Boolean(state.creds?.registered || state.creds?.me?.id);

    const browser = (USE_ANDROID_PROFILE && isRegistered)
        ? (typeof Browsers.android === 'function' ? Browsers.android('Chrome') : ['Chrome', 'Android', ''])
        : Browsers.ubuntu('Chrome');

    const pairingNumber = getPairingNumber();
    console.log(`📱 [SOCKET] Profile: ${Array.isArray(browser) ? browser.filter(Boolean).join(' / ') : browser}`);
    console.log(`🔑 [SOCKET] Auth Mode: ${isRegistered ? 'REGISTERED SESSION' : (pairingNumber ? `PAIRING CODE (${pairingNumber})` : 'QR CODE')}`);

    const sock = makeWASocket({
        version,
        logger,
        auth: {
            creds: state.creds,
            keys: makeCacheableSignalKeyStore(state.keys, logger)
        },
        browser,
        printQRInTerminal: false,
        msgRetryCounterCache,
        cachedGroupMetadata: async (jid) => {
            const cached = groupCache.get(jid);
            if (cached) return cached;
            try {
                const meta = await activeSock?.groupMetadata(jid);
                if (meta) groupCache.set(jid, meta);
                return meta;
            } catch (_) {
                return undefined;
            }
        },
        syncFullHistory: false,
        shouldSyncHistoryMessage: () => false,
        markOnlineOnConnect: true,
        generateHighQualityLinkPreview: false,
        connectTimeoutMs: 60000,
        defaultQueryTimeoutMs: 60000,
        keepAliveIntervalMs: 25000,
        retryRequestDelayMs: 250,
        maxMsgRetryCount: 5,
        transactionOpts: { maxCommitRetries: 3, delayBetweenTriesMs: 500 },
        getMessage: async (key) => {
            const stored = getStoredMessage(key?.id);
            return stored?.message || undefined;
        }
    });

    require('../utils/presenceTracker').attachPresenceTracker(sock);

    activeSock = sock;
    sock.groupCache = groupCache;
    sock.bootTime = Math.floor(Date.now() / 1000);
    sock.lastEventAt = Date.now();
    attachVvCache(sock);

    sock.brand = {
        getImage: banner.getImage,
        getVideo: banner.getVideo,
        getAudio: banner.getAudio,
        getMedia: banner.getMedia,
        sendAudio: (jid, opts) => banner.sendAudio(sock, jid, opts),
        send: (jid, caption, opts) => banner.sendBranded(sock, jid, caption, opts)
    };

    // FIX (Baileys #2858): Ack top-level <status> stanzas so WhatsApp releases held-back messages
    sock.ws?.on('CB:status', async (node) => {
        try {
            const { from, id, participant, recipient, type } = node?.attrs || {};
            if (!from || !id) return;

            await sock.sendNode({
                tag: 'ack',
                attrs: {
                    id,
                    to: from,
                    class: 'status',
                    ...(participant ? { participant } : {}),
                    ...(recipient ? { recipient } : {}),
                    ...(type ? { type } : {})
                }
            });
            console.log(`✅ [STATUS ACK] Acked status stanza ${id}`);
        } catch (_) {}
    });

    // Trace non-status raw packets arriving from WhatsApp
    sock.ws?.on('CB:message', (node) => {
        const { from, id } = node?.attrs || {};
        if (from && from !== 'status@broadcast' && !from.endsWith('@newsletter')) {
            console.log(`📡 [RAW] packet from=${from} id=${id}`);
        }
    });

    let pairingRequested = false;

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('lid-mapping.update', (mappings) => {
        if (!mappings || typeof mappings !== 'object') return;
        for (const [lid, pn] of Object.entries(mappings)) {
            saveMapping(lid, pn);
        }
    });

    sock.ev.on('groups.upsert', (groups) => {
        for (const meta of (groups || [])) {
            if (meta?.id) groupCache.set(meta.id, meta);
        }
    });

    sock.ev.on('groups.update', async (updates) => {
        for (const event of (updates || [])) {
            if (!event?.id) continue;
            try {
                const meta = await sock.groupMetadata(event.id);
                if (meta) groupCache.set(event.id, meta);
            } catch (_) {
                groupCache.del(event.id);
            }
        }
    });

    sock.ev.on('group-participants.update', async (update) => {
        if (update?.id) {
            try {
                const meta = await sock.groupMetadata(update.id);
                if (meta) groupCache.set(update.id, meta);
            } catch (_) {
                groupCache.del(update.id);
            }
        }
        handleGroupParticipants(sock, update).catch((err) => {
            console.error('[GROUP EVENT ERROR]:', err.message);
        });
    });

    sock.ev.on('call', (calls) => {
        handleAntiCall(sock, calls).catch((err) => {
            console.error('[CALL EVENT ERROR]:', err.message);
        });
    });

    sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
        if (qr && !sock.authState.creds.registered) {
            if (pairingNumber && !pairingRequested) {
                pairingRequested = true;
                console.log(`🔐 [PAIRING] Socket ready. Requesting code for ${pairingNumber}...`);
                setTimeout(async () => {
                    try {
                        if (sock.authState.creds.registered) return;
                        const code = await sock.requestPairingCode(pairingNumber);
                        const formatted = code?.match(/.{1,4}/g)?.join('-') || code;
                        console.log(`\n========================================`);
                        console.log(`🔐 PAIRING CODE: ${formatted}`);
                        console.log(`========================================\n`);
                    } catch (err) {
                        pairingRequested = false;
                        console.error('[PAIRING ERROR]:', err.message);
                    }
                }, 2500);
            } else if (!pairingNumber) {
                console.log('\n📱 [QR] Scan in WhatsApp → Linked Devices:');
                if (qrcode) {
                    qrcode.generate(qr, { small: true });
                } else {
                    console.log('⚠️ qrcode-terminal not installed! Run: npm install qrcode-terminal');
                }
                console.log(`🔗 Backup QR Image: https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=${encodeURIComponent(qr)}\n`);
            }
        }

        if (connection === 'connecting') {
            console.log('🔄 [SOCKET] Connecting to WhatsApp...');
        }

        if (connection === 'open') {
            sock.bootTime = Math.floor(Date.now() / 1000);
            sock.lastEventAt = Date.now();
            console.log(`⚡ [${process.env.BOT_NAME || 'TECHBROS-MD'}] Connected & Ready!`);

            // Force active presence so WhatsApp pushes incoming messages immediately
            sock.sendPresenceUpdate('available').catch(() => {});

            // Real IQ ping + 30m deaf-session watchdog every 45s
            clearInterval(watchdogTimer);
            let missedPings = 0;
            watchdogTimer = setInterval(async () => {
                if (activeSock !== sock) return clearInterval(watchdogTimer);

                // Auto-refresh if socket goes "deaf" (no messages received for 30 mins)
                if (Date.now() - (sock.lastEventAt || 0) > 30 * 60 * 1000) {
                    console.log('🔄 [WATCHDOG] 30m idle/deaf check — refreshing socket...');
                    clearInterval(watchdogTimer);
                    return startSocket(commands);
                }

                try {
                    if (sock.ws?.isOpen === false) throw new Error('WebSocket closed');
                    await Promise.race([
                        sock.query({
                            tag: 'iq',
                            attrs: { to: '@s.whatsapp.net', type: 'get', xmlns: 'w:p' },
                            content: [{ tag: 'ping', attrs: {} }]
                        }),
                        new Promise((_, reject) => setTimeout(() => reject(new Error('IQ ping timeout')), 10000))
                    ]);
                    missedPings = 0;
                } catch (_) {
                    missedPings++;
                    if (missedPings >= 2) {
                        console.log('⏰ [WATCHDOG] Socket went silent — auto-waking...');
                        clearInterval(watchdogTimer);
                        startSocket(commands);
                    }
                }
            }, 45000);

            if (!startupSent) {
                startupSent = true;
                sendStartupMessage(sock, commands?.size || 0).catch((err) => {
                    console.error('[STARTUP ERROR]:', err.message);
                });
            }
        }

        if (connection === 'close') {
            clearInterval(watchdogTimer);

            const statusCode = lastDisconnect?.error?.output?.statusCode;
            const errMsg = String(lastDisconnect?.error?.message || '');

            console.log(`⚠️ [SOCKET] Closed (code: ${statusCode || 'unknown'}).`);

            if (errMsg.includes('Bad MAC') || errMsg.includes('No session')) {
                cleanCorruptKeys(sessionDir);
            }

            if (statusCode === DisconnectReason.loggedOut || statusCode === 401) {
                console.log('🛑 [SOCKET] Auth rejected (401). Session was NOT deleted — reconnect stopped.');
                return;
            }

            if (statusCode === DisconnectReason.connectionReplaced || statusCode === 440) {
                console.log('🛑 [SOCKET] Connection replaced (440) by another instance. Stopping reconnect to protect session.');
                return;
            }

            const delay = (statusCode === DisconnectReason.restartRequired || statusCode === 515) ? 500 : 3000;
            clearTimeout(reconnectTimer);
            reconnectTimer = setTimeout(() => startSocket(commands), delay);
        }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if ((type !== 'notify' && type !== 'append') || !messages?.length) return;
        sock.lastEventAt = Date.now();

        for (const rawMsg of messages) {
            if (!rawMsg?.message) continue;
            const jid = rawMsg.key?.remoteJid || '';

            // Cache incoming statuses silently for statusMentionMessage recovery
            if (jid === 'status@broadcast') {
                cacheStatusMessage(rawMsg);
                continue;
            }

            // Skip WhatsApp Channels so they don't spam logs or caches
            if (jid.endsWith('@newsletter')) continue;

            // Ignore old history sync messages on append
            const ts = Number(rawMsg.messageTimestamp || 0);
            if (type === 'append' && ts && ts < sock.bootTime - 5) continue;

            // Trace decrypted messages reaching the handler
            console.log(`📩 [IN] type=${type} from=${jid} fromMe=${rawMsg.key?.fromMe} keys=${Object.keys(rawMsg.message).join(',')}`);

            handleMessage(sock, rawMsg, commands).catch((err) => {
                if (String(err.message || '').includes('Bad MAC')) {
                    cleanCorruptKeys(sessionDir);
                }
                console.error('[MSG HANDLER ERROR]:', err.message);
            });
        }
    });

    sock.ev.on('messages.update', (updates) => {
        handleMessageUpdates(sock, updates).catch((err) => {
            console.error('[ANTIDELETE UPDATE ERROR]:', err.message);
        });
    });

    return sock;
}

module.exports = startSocket;
module.exports.startSocket = startSocket;
module.exports.connectToWhatsApp = startSocket;
