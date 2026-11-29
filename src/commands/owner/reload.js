const { loadCommands, commands } = require('../../core/loader');

module.exports = {
    name: 'reload',
    aliases: ['refresh'],
    description: 'Hot-reload all command plugins without restarting',
    ownerOnly: true,
    async execute(sock, m) {
        loadCommands();
        await m.reply(`🔄 Hot-reloaded *${commands.size}* Techbros MD commands!`);
    }
};
