const Database = require('better-sqlite3');
const fs = require('fs-extra');
const path = require('path');

class SQLiteAdapter {
    constructor() {
        const dataDir = path.join(__dirname, '../../../data');
        fs.ensureDirSync(dataDir);
        this.db = new Database(path.join(dataDir, 'techbros_md.sqlite'));
        this.db.pragma('journal_mode = WAL');
        this.initTables();
    }

    initTables() {
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS groups (
                jid TEXT PRIMARY KEY,
                antilink INTEGER DEFAULT 0,
                antilinkAction TEXT DEFAULT 'delete',
                welcome INTEGER DEFAULT 0,
                welcomeText TEXT DEFAULT 'Welcome @user to *@group*! Please read the group rules.',
                goodbye INTEGER DEFAULT 0,
                goodbyeText TEXT DEFAULT 'Goodbye @user, we will miss you!',
                antidelete INTEGER DEFAULT 1,
                warns TEXT DEFAULT '{}'
            );

            CREATE TABLE IF NOT EXISTS users (
                jid TEXT PRIMARY KEY,
                name TEXT DEFAULT 'User',
                banned INTEGER DEFAULT 0,
                xp INTEGER DEFAULT 0,
                level INTEGER DEFAULT 1,
                wallet INTEGER DEFAULT 500,
                bank INTEGER DEFAULT 0,
                lastDaily INTEGER DEFAULT 0,
                commandsUsed INTEGER DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT
            );
        `);
    }

    async getGroup(jid) {
        let row = this.db.prepare('SELECT * FROM groups WHERE jid = ?').get(jid);
        if (!row) {
            this.db.prepare('INSERT INTO groups (jid) VALUES (?)').run(jid);
            row = this.db.prepare('SELECT * FROM groups WHERE jid = ?').get(jid);
        }
        return {
            ...row,
            antilink: Boolean(row.antilink),
            welcome: Boolean(row.welcome),
            goodbye: Boolean(row.goodbye),
            antidelete: Boolean(row.antidelete),
            warns: JSON.parse(row.warns || '{}')
        };
    }

    async updateGroup(jid, data) {
        const current = await this.getGroup(jid);
        const merged = { ...current, ...data };
        this.db.prepare(`
            UPDATE groups SET
                antilink = ?,
                antilinkAction = ?,
                welcome = ?,
                welcomeText = ?,
                goodbye = ?,
                goodbyeText = ?,
                antidelete = ?,
                warns = ?
            WHERE jid = ?
        `).run(
            merged.antilink ? 1 : 0,
            merged.antilinkAction,
            merged.welcome ? 1 : 0,
            merged.welcomeText,
            merged.goodbye ? 1 : 0,
            merged.goodbyeText,
            merged.antidelete ? 1 : 0,
            JSON.stringify(merged.warns || {}),
            jid
        );
        return merged;
    }

    async getAllGroups() {
        return this.db.prepare('SELECT jid FROM groups').all().map((r) => r.jid);
    }

    async getUser(jid) {
        let row = this.db.prepare('SELECT * FROM users WHERE jid = ?').get(jid);
        if (!row) {
            this.db.prepare('INSERT INTO users (jid) VALUES (?)').run(jid);
            row = this.db.prepare('SELECT * FROM users WHERE jid = ?').get(jid);
        }
        return {
            ...row,
            banned: Boolean(row.banned)
        };
    }

    async updateUser(jid, data) {
        const current = await this.getUser(jid);
        const merged = { ...current, ...data };
        this.db.prepare(`
            UPDATE users SET
                name = ?,
                banned = ?,
                xp = ?,
                level = ?,
                wallet = ?,
                bank = ?,
                lastDaily = ?,
                commandsUsed = ?
            WHERE jid = ?
        `).run(
            merged.name,
            merged.banned ? 1 : 0,
            merged.xp,
            merged.level,
            merged.wallet,
            merged.bank,
            merged.lastDaily,
            merged.commandsUsed,
            jid
        );
        return merged;
    }

    async getTopUsers(limit = 10) {
        return this.db.prepare('SELECT * FROM users ORDER BY (wallet + bank) DESC LIMIT ?').all(limit);
    }

    async getSetting(key, defaultValue = null) {
        const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
        return row ? JSON.parse(row.value) : defaultValue;
    }

    async setSetting(key, value) {
        this.db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, JSON.stringify(value));
    }
}

module.exports = SQLiteAdapter;
