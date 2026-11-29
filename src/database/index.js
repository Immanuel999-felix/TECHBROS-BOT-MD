const settings = require('../config/settings');
const SQLiteAdapter = require('./adapters/sqlite.adapter');
const MongoAdapter = require('./adapters/mongo.adapter');

class DatabaseManager {
    constructor() {
        this.adapter = null;
        this.type = 'sqlite';
    }

    async init() {
        if (settings.dbType === 'mongo' && settings.mongoUri) {
            try {
                const mongo = new MongoAdapter(settings.mongoUri);
                await mongo.connect();
                this.adapter = mongo;
                this.type = 'mongodb';
                return;
            } catch (err) {
                console.error('⚠️ [DATABASE] MongoDB connection failed, falling back to SQLite:', err.message);
            }
        }

        this.adapter = new SQLiteAdapter();
        this.type = 'sqlite';
        console.log('🗄️ [DATABASE] SQLite (WAL Mode) initialized successfully!');
    }

    getGroup(jid) {
        return this.adapter.getGroup(jid);
    }

    updateGroup(jid, data) {
        return this.adapter.updateGroup(jid, data);
    }

    getAllGroups() {
        return this.adapter.getAllGroups();
    }

    getUser(jid) {
        return this.adapter.getUser(jid);
    }

    updateUser(jid, data) {
        return this.adapter.updateUser(jid, data);
    }

    getTopUsers(limit = 10) {
        return this.adapter.getTopUsers(limit);
    }

    getSetting(key, defaultValue = null) {
        return this.adapter.getSetting(key, defaultValue);
    }

    setSetting(key, value) {
        return this.adapter.setSetting(key, value);
    }
}

module.exports = new DatabaseManager();
