const {
    trackJid,
    untrackJid,
    getActivity,
    getAllTracked,
    normalizeJid
} = require('../../utils/presenceTracker');

function formatTimeAgo(ts) {
    if (!ts) return 'Never seen yet';
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return `${diffSec}s ago`;
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ${mins % 60}m ago`;
    const days = Math.floor(hrs / 24);
    return `${days}d ${hrs % 24}h ago`;
}

function resolveTarget(m, args) {
    if (m.quoted?.sender) return m.quoted.sender;
    if (m.mentionedJid?.[0]) return m.mentionedJid[0];
    if (args[0] && /^[+0-9\s-]{7,}$/.test(args.join(' '))) {
        return normalizeJid(args.join(''));
    }
    if (m.chat && !m.chat.endsWith('@g.us')) return m.chat;
    return null;
}

module.exports = {
    name: 'lastseen',
    aliases: ['track', 'untrack', 'seen'],
    category: 'tools',
    description: 'Track and check a contact’s online/last active time.',
    async execute(sock, m, args) {
        const body = (m.text || m.body || '').trim();
        const usedCmd = body.slice(1).split(/\s+/)[0]?.toLowerCase() || 'lastseen';

        if (args[0]?.toLowerCase() === 'list') {
            const list = getAllTracked();
            if (!list.length) return m.reply('📭 No contacts are currently being tracked.');
            const lines = list.map((jid, i) => {
                const info = getActivity(jid)?.data;
                const status = info?.status === 'available' ? '🟢 Online' : `🕒 ${formatTimeAgo(info?.lastActive)}`;
                return `${i + 1}. @${jid.split('@')[0]} — ${status}`;
            });
            return sock.sendMessage(m.chat, {
                text: `📡 *Tracked Contacts (${list.length})*\n\n${lines.join('\n')}`,
                mentions: list
            }, { quoted: m });
        }

        const target = resolveTarget(m, args);
        if (!target) {
            return m.reply(
                '📡 *Usage:*\n' +
                '• `.track 2348012345678` (or reply/use in DM)\n' +
                '• `.lastseen` (check status)\n' +
                '• `.untrack 2348012345678`\n' +
                '• `.track list`'
            );
        }

        if (usedCmd === 'untrack') {
            const removed = untrackJid(target);
            return m.reply(removed
                ? `🛑 Stopped tracking *${target.split('@')[0]}*.`
                : `⚠️ *${target.split('@')[0]}* wasn't on your track list.`);
        }

        if (usedCmd === 'track') {
            await trackJid(sock, target);
            return m.reply(`📡 Now tracking *${target.split('@')[0]}*. Use \`.lastseen\` anytime to check.`);
        }

        // Default: .lastseen / .seen
        await trackJid(sock, target);
        const info = getActivity(target);
        const d = info?.data;

        if (!d) {
            return m.reply(`📡 Subscribed to *${target.split('@')[0]}*.\nNo activity logged yet—check back in a bit.`);
        }

        const stateLabel = {
            available: '🟢 Online now',
            composing: '✍️ Typing...',
            recording: '🎙️ Recording audio...',
            messaged: '💬 Recently active',
            unavailable: '⚫ Offline'
        }[d.status] || '⚫ Offline';

        const signalLabels = {
            presence: 'Online Presence',
            message: 'Direct Message',
            group_msg: 'Group Message',
            status_post: 'WhatsApp Status',
            reaction: 'Message Reaction',
            read_receipt: 'Read Receipt',
            played_vn: 'Played Voice Note'
        };

        const exactTime = d.lastActive
            ? new Date(d.lastActive).toLocaleString('en-NG', { timeZone: 'Africa/Lagos' })
            : 'N/A';

        const report = [
            `📡 *Activity Report — ${target.split('@')[0]}*`,
            `• *Status:* ${stateLabel}`,
            `• *Last Active:* ${formatTimeAgo(d.lastActive)}`,
            `• *Detected Via:* ${signalLabels[d.lastSignal] || d.lastSignal || 'Unknown'}`,
            d.lastDelivered ? `• *Phone Reached (Delivered):* ${formatTimeAgo(d.lastDelivered)}` : null,
            `• *Timestamp:* ${exactTime}`
        ].filter(Boolean).join('\n');

        return m.reply(report);
    }
};
