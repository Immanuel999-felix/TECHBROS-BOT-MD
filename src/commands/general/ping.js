const os = require('os');
const { performance } = require('perf_hooks');

let db = { type: 'sqlite' };
try { db = require('../../database'); } catch (_) {}

function formatDuration(totalSeconds) {
    const s = Math.floor(totalSeconds);
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return `${d > 0 ? `${d}d ` : ''}${h}h ${m}m ${sec}s`;
}

module.exports = {
    name: 'ping',
    aliases: ['speed', 'latency', 'status'],
    category: 'general',
    description: 'Check real WhatsApp server latency and system telemetry.',

    async execute(sock, m) {
        const botName = process.env.BOT_NAME || 'TECHBROS-MD ❄️';
        const chatJid = m.chat || m.key?.remoteJid;
        const quoted = m.raw || m;

        // 1. Measure real Node.js event-loop responsiveness
        const loopStart = performance.now();
        await new Promise((resolve) => setImmediate(resolve));
        const loopLatency = `${(performance.now() - loopStart).toFixed(3)} ms`;

        // 2. Measure real round-trip ping to WhatsApp's servers
        let waPing = 'N/A';
        try {
            const waStart = performance.now();
            await Promise.race([
                sock.query({
                    tag: 'iq',
                    attrs: { to: '@s.whatsapp.net', type: 'get', xmlns: 'w:p' },
                    content: [{ tag: 'ping', attrs: {} }]
                }),
                new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000))
            ]);
            waPing = `${(performance.now() - waStart).toFixed(2)} ms`;
        } catch (_) {
            waPing = 'Timeout';
        }

        // 3. Real process & host telemetry
        const botRam = (process.memoryUsage().rss / 1024 / 1024).toFixed(1);
        const totalRam = (os.totalmem() / 1024 / 1024 / 1024).toFixed(2);
        const usedRam = ((os.totalmem() - os.freemem()) / 1024 / 1024 / 1024).toFixed(2);
        const cpus = os.cpus() || [];
        const cpuModel = (cpus[0]?.model || 'Virtual Core').replace(/\s+/g, ' ').trim();
        const dbType = String(db?.type || 'sqlite').toUpperCase();
        const botUptime = formatDuration(process.uptime());
        const hostUptime = formatDuration(os.uptime());

        const statusText =
            `╭─〔 *${botName} — TELEMETRY* 〕\n` +
            `│ 🌐 *WA Server Ping:* ${waPing}\n` +
            `│ ⚡ *Event Loop:* ${loopLatency}\n` +
            `│ 🗄️ *Database:* ${dbType}\n` +
            `│ 💾 *Bot RAM:* ${botRam} MB\n` +
            `│ 🧠 *Host RAM:* ${usedRam} / ${totalRam} GB\n` +
            `│ 🖥️ *CPU:* ${cpuModel} (${cpus.length || 1}x)\n` +
            `│ ⏱️ *Bot Uptime:* ${botUptime}\n` +
            `│ 🔌 *Host Uptime:* ${hostUptime}\n` +
            `│ ✅ *State:* Online & Active\n` +
            `╰──────────────────────`;

        if (!chatJid) return m.reply(statusText);

        // Pull cached 3D banner for fast rich-card header without slowing down ping
        const thumb = await sock.brand?.getImage().catch(() => null);

        return sock.sendMessage(
            chatJid,
            {
                text: statusText,
                ...(thumb
                    ? {
                          contextInfo: {
                              externalAdReply: {
                                  title: botName,
                                  body: `WA Ping: ${waPing} • Uptime: ${botUptime}`,
                                  mediaType: 1,
                                  renderLargerThumbnail: true,
                                  thumbnail: thumb,
                                  sourceUrl: process.env.CHANNEL_URL || 'https://github.com/Realest-ice'
                              }
                          }
                      }
                    : {})
            },
            quoted ? { quoted } : {}
        );
    }
};
