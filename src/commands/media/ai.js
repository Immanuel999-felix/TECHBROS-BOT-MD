const axios = require('axios');
const settings = require('../../config/settings');

module.exports = {
    name: 'ai',
    aliases: ['gpt', 'ask'],
    description: 'Ask Techbros AI a question (.ai <prompt>)',
    async execute(sock, m, args) {
        const prompt = args.join(' ') || m.quoted?.text;
        if (!prompt) return m.reply('❌ Provide a question. Example: *.ai Explain recursion simply*');
        if (!settings.aiApiKey) return m.reply('⚠️ Set `AI_API_KEY` in your `.env` file to enable AI chat.');

        await m.react('🤖');
        try {
            const res = await axios.post(
                `${settings.aiBaseUrl}/chat/completions`,
                {
                    model: settings.aiModel,
                    messages: [
                        { role: 'system', content: 'You are Techbros AI, a sharp, helpful WhatsApp assistant.' },
                        { role: 'user', content: prompt }
                    ]
                },
                {
                    headers: {
                        Authorization: `Bearer ${settings.aiApiKey}`,
                        'Content-Type': 'application/json'
                    }
                }
            );

            const reply = res.data.choices?.[0]?.message?.content || 'No response generated.';
            await m.reply(reply.trim());
        } catch (err) {
            await m.reply(`❌ AI Error: ${err.response?.data?.error?.message || err.message}`);
        }
    }
};
