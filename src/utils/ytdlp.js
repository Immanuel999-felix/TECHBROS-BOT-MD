const fs = require('fs');
const path = require('path');
const axios = require('axios');
const { execFileSync } = require('child_process');

const BIN_DIR = path.join(process.cwd(), 'bin');
let resolvedPath = null;
let downloadPromise = null;

function getBinaryInfo() {
    const { platform, arch } = process;
    if (platform === 'win32') {
        return { file: 'yt-dlp.exe', asset: 'yt-dlp.exe' };
    }
    if (platform === 'darwin') {
        return { file: 'yt-dlp', asset: 'yt-dlp_macos' };
    }
    // Linux standalone binaries (no Python required on Node Docker containers)
    if (arch === 'arm64') {
        return { file: 'yt-dlp', asset: 'yt-dlp_linux_aarch64' };
    }
    return { file: 'yt-dlp', asset: 'yt-dlp_linux' };
}

function isExecutable(binPath) {
    try {
        execFileSync(binPath, ['--version'], { stdio: 'ignore', timeout: 5000 });
        return true;
    } catch (_) {
        return false;
    }
}

async function ensureYtDlp() {
    if (resolvedPath) return resolvedPath;

    const { file, asset } = getBinaryInfo();
    const localBin = path.join(BIN_DIR, file);

    // 1. Check custom env path, local ./bin/, or system PATH
    const candidates = [process.env.YTDLP_PATH, localBin, 'yt-dlp'].filter(Boolean);
    for (const bin of candidates) {
        if (fs.existsSync(bin) && process.platform !== 'win32') {
            try { fs.chmodSync(bin, 0o755); } catch (_) {}
        }
        if (isExecutable(bin)) {
            resolvedPath = bin;
            return resolvedPath;
        }
    }

    // 2. Auto-download standalone binary into ./bin/ (no sudo needed)
    if (!downloadPromise) {
        downloadPromise = (async () => {
            if (!fs.existsSync(BIN_DIR)) fs.mkdirSync(BIN_DIR, { recursive: true });
            const url = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${asset}`;
            console.log(`⬇️ [YT-DLP] Auto-downloading standalone binary (${asset})...`);

            const res = await axios.get(url, {
                responseType: 'stream',
                timeout: 60000,
                maxRedirects: 5
            });

            await new Promise((resolve, reject) => {
                const writer = fs.createWriteStream(localBin);
                res.data.pipe(writer);
                writer.on('finish', resolve);
                writer.on('error', reject);
            });

            if (process.platform !== 'win32') {
                fs.chmodSync(localBin, 0o755);
            }

            if (!isExecutable(localBin)) {
                throw new Error('Downloaded binary could not execute on this host.');
            }

            console.log(`✅ [YT-DLP] Ready at ${localBin}`);
            resolvedPath = localBin;
            return resolvedPath;
        })().catch((err) => {
            console.warn(`⚠️ [YT-DLP] Auto-install skipped (${err.message}). Using API waterfall.`);
            downloadPromise = null;
            return null;
        });
    }

    return downloadPromise;
}

module.exports = { ensureYtDlp };
