let bioInterval = null;
let currentBioText = ''; 

module.exports = {
    name: 'autobio',
    category: 'automation',
    desc: 'Set a live digital clock in the bot bio.',
    async execute(ctx) { 
        const sock = ctx.wa || ctx.client || ctx.sock || arguments[0];
        const chatId = ctx.from || ctx.raw?.key?.remoteJid || arguments[1]?.key?.remoteJid;
        const args = ctx.args || arguments[2] || [];

        const reply = async (text) => {
            if (typeof ctx.reply === 'function') {
                try { await ctx.reply(text); } catch(e){}
            } else if (sock && chatId) {
                try { await sock.sendMessage(chatId, { text }); } catch(e){}
            }
        };

        const action = Array.isArray(args) ? (args[0] || '').toLowerCase() : '';

        if (action === 'off') {
            if (bioInterval) {
                clearInterval(bioInterval);
                bioInterval = null;
                currentBioText = '';
                await reply('🛑 Live clock bio stopped.');
                return;
            }
            await reply('⚠️ Live clock bio is not running.');
            return;
        }

        const formatText = Array.isArray(args) ? args.join(' ').trim() : String(args || '').trim();
        if (!formatText) {
            await reply('❌ Set your custom text!\n*Example:* `.autobio Aye aye😅`');
            return;
        }

        currentBioText = formatText;
        await reply(`✅ Live clock started! (Updates every 5 mins to prevent universal rate limits).`);

        await pushLiveClockBio(sock);

        if (bioInterval) clearInterval(bioInterval);

        // Universally safe 5-min threshold
        bioInterval = setInterval(async () => {
            await pushLiveClockBio(sock);
        }, 300000); 
    }
};

async function pushLiveClockBio(sock) {
    if (!currentBioText || !sock?.updateProfileStatus) return;
    try {
        const now = new Date();
        const currentTime = now.toLocaleTimeString('en-NG', { timeZone: 'Africa/Lagos', hour: '2-digit', minute: '2-digit', hour12: true });
        const currentDate = now.toLocaleDateString('en-NG', { timeZone: 'Africa/Lagos', day: '2-digit', month: '2-digit', year: 'numeric' });

        const updatedText = `⌚ ${currentTime} | 📅 ${currentDate} | ${currentBioText}`;
        await sock.updateProfileStatus(updatedText);
    } catch (err) {
        // Silent catch prevents crashing on restricted hosts
    }
}
