const NodeCache = require('node-cache');
const settings = require('../config/settings');

const cooldownCache = new NodeCache({ stdTTL: settings.cooldownSeconds });

exports.checkCooldown = (sender, cmdName) => {
    const key = `${sender}_${cmdName}`;
    if (cooldownCache.has(key)) {
        return true;
    }
    cooldownCache.set(key, true);
    return false;
};
