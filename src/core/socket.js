const fs = require('fs');
const path = require('path');
const pino = require('pino');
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
const { handleMessage } = require('../handlers/message.handler');

// =======================================================
// SWITCH: true = Android QR (for .vv) | false = Ubuntu Pairing Code
// =======================================================
const USE_QR_ANDROID = true;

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

function getPairingNumber() {
    if (USE_QR_ANDROID) return '';
    const raw =
        process.env.PAIRING_NUMBER ||
        process.env.PHONE_NUMBER ||
        process.env.BOT_NUMBER ||
        '';
    return raw.replace(/[^0-9]/g, '');
}

function resolveSessionDir() {
    if (process.env.SESSION_DIR) return path.resolve(process.cwd(), process.env.SESSION_DIR);

    const root = process.cwd();
    const preferred = path.join(root, 'session_auth');
    if (fs.existsSync(path.join(preferred, 'creds.json'))) return preferred;

    const ignore = new Set(['node_modules', '.git', 'assets', 'src']);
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
    return [2, 3000, 1042466098];
}

async function startSocket(commands = new Map()) {
    const sessionDir = resolveSessionDir();
    console.log(`🔌 [SOCKET] Initializing Baileys v7 (session: ${path.relative(process.cwd(), sessionDir) || 'session_auth'})...`);

    const { state, saveCreds } = await useMultiFileAuthState(sessionDir);
    const version = await getLiveWaVersion();
    console.log(`🌐 [SOCKET] WA Web version: ${version.join('.')}`);

    const logger = pino({ level: 'silent' });
    const browser = USE_QR_ANDROID
        ? (typeof Browsers.android === 'function' ? Browsers.android('13') : ['Android', 'Chrome', '13'])
        : Browsers.ubuntu('Chrome');

    console.log(`📱 [SOCKET] Profile: ${Array.isArray(browser) ? browser.join(' / ') : browser}`);
    console.log(`🔑 [SOCKET] Auth Mode: ${USE_QR_ANDROID ? 'QR CODE (Android Companion)' : 'PAIRING CODE (Ubuntu Web)'}`);

    const sock = makeWASocket({
        version,
        logger,
        auth: {
            creds: state.creds,
            keys: makeCacheableSignalKeyStore(state.keys, logger)
        },
        browser,
        syncFullHistory: false,
        shouldSyncHistoryMessage: () => false,
        markOnlineOnConnect: false,
        generateHighQualityLinkPreview: false,
        connectTimeoutMs: 30000,
        defaultQueryTimeoutMs: 20000,
        keepAliveIntervalMs: 25000,
        getMessage: async () => undefined
    });

    sock.bootTime = Math.floor(Date.now() / 1000);
    attachVvCache(sock);

    const pairingNumber = getPairingNumber();
    let pairingRequested = false;

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('lid-mapping.update', (mappings) => {
        if (!mappings || typeof mappings !== 'object') return;
        for (const [lid, pn] of Object.entries(mappings)) {
            saveMapping(lid, pn);
        }
    });

    sock.ev.on('group-participants.update', (update) => {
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
                try {
                    const code = await sock.requestPairingCode(pairingNumber);
                    const formatted = code?.match(/.{1,4}/g)?.join('-') || code;
                    console.log(`\n========================================`);
                    console.log(`🔐 PAIRING CODE: ${formatted}`);
                    console.log(`========================================\n`);
                } catch (err) {
                    console.error('[PAIRING ERROR]:', err.message);
                }
            } else if (!pairingNumber) {
                console.log('\n📱 [QR] Scan in WhatsApp → Linked Devices (rotate phone to landscape if wrapped):');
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
            console.log(`⚡ [${process.env.BOT_NAME || 'TECHBROS-MD'}] Connected & Ready!`);

            sendStartupMessage(sock, commands?.size || 0).catch((err) => {
                console.error('[STARTUP ERROR]:', err.message);
            });
        }

        if (connection === 'close') {
            const statusCode = lastDisconnect?.error?.output?.statusCode;
            const isLoggedOut = statusCode === DisconnectReason.loggedOut || statusCode === 401;

            console.log(`⚠️ [SOCKET] Closed (code: ${statusCode || 'unknown'}).`);

            if (isLoggedOut) {
                console.log('🛑 [SOCKET] Auth rejected (401). Session was NOT deleted — reconnect stopped.');
                return;
            }

            clearTimeout(reconnectTimer);
            reconnectTimer = setTimeout(() => startSocket(commands), 3000);
        }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify' || !messages?.length) return;

        for (const rawMsg of messages) {
            if (!rawMsg?.message) continue;
            if (rawMsg.key?.remoteJid === 'status@broadcast') continue;

            handleMessage(sock, rawMsg, commands).catch((err) => {
                console.error('[MSG HANDLER ERROR]:', err.message);
            });
        }
    });

    return sock;
}

module.exports = startSocket;
module.exports.startSocket = startSocket;
module.exports.connectToWhatsApp = startSocket;

