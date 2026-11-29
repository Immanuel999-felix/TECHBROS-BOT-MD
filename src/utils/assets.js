const fs = require('fs');
const path = require('path');

const ASSETS_DIR = path.join(process.cwd(), 'assets');

function getAsset(envKey, localFilename) {
    if (process.env[envKey]) return { url: process.env[envKey] };
    const fullPath = path.join(ASSETS_DIR, localFilename);
    if (fs.existsSync(fullPath)) return fs.readFileSync(fullPath);
    return null;
}

module.exports = {
    getBotBanner: () => getAsset('BOT_BANNER_URL', 'banner.jpg'),
    getBotLogo: () => getAsset('BOT_LOGO_URL', 'logo.jpg')
};
