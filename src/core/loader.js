const fs = require('fs');
const path = require('path');

const commands = new Map();
const aliases = new Map();

function loadCommands() {
    commands.clear();
    aliases.clear();

    const commandsDir = path.join(__dirname, '../commands');
    if (!fs.existsSync(commandsDir)) fs.mkdirSync(commandsDir, { recursive: true });

    const categories = fs.readdirSync(commandsDir);

    for (const category of categories) {
        const categoryPath = path.join(commandsDir, category);
        if (!fs.statSync(categoryPath).isDirectory()) continue;

        const files = fs.readdirSync(categoryPath).filter((f) => f.endsWith('.js'));
        for (const file of files) {
            const filePath = path.join(categoryPath, file);
            try {
                delete require.cache[require.resolve(filePath)];
                const cmd = require(filePath);
                if (cmd && cmd.name) {
                    cmd.category = category;
                    commands.set(cmd.name.toLowerCase(), cmd);
                    if (Array.isArray(cmd.aliases)) {
                        cmd.aliases.forEach((alias) => {
                            aliases.set(alias.toLowerCase(), cmd.name.toLowerCase());
                        });
                    }
                }
            } catch (err) {
                console.error(`❌ Failed to load command ${file}:`, err);
            }
        }
    }

    console.log(`✅ [TECHBROS-MD] Loaded ${commands.size} commands & ${aliases.size} aliases.`);
    return commands;
}

function getCommand(name) {
    const lower = name.toLowerCase();
    if (commands.has(lower)) return commands.get(lower);
    if (aliases.has(lower)) return commands.get(aliases.get(lower));
    return null;
}

module.exports = { commands, aliases, loadCommands, getCommand };
