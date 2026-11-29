module.exports = {
    name: 'poststatus',
    aliases: ['story'],
    category: 'owner',
    ownerOnly: true,
    desc: 'Make the bot post a 24-hour Status Story',
    async execute(ctx) { 
        const text = ctx.argText?.trim();
        
        try {
            if (!text) {
                const ram = (process.memoryUsage().rss / 1024 / 1024).toFixed(1);
                const defaultText = `🚀 *TECHBROS MD ONLINE*\n\n⚙️ Engine: Baileys v7 + SQLite\n💾 RAM: ${ram}MB\n👨‍💻 Dev: Realest_ice`;
                
                await ctx.wa.sendMessage('status@broadcast', { 
                    text: defaultText,
                    backgroundColor: '#000000', 
                    font: 1 
                });
                
                return ctx.reply('✅ System stats posted to the bot\'s 24-hour Status!');
            }

            await ctx.wa.sendMessage('status@broadcast', { 
                text: text,
                backgroundColor: '#1e1e1e', 
                font: 1
            });

            await ctx.reply('✅ Custom message posted to the bot\'s 24-hour Status!');
        } catch (err) {
            console.error('[STATUS ERROR]:', err);
            await ctx.reply('❌ Failed to push status to the Updates tab.');
        }
    }
};
