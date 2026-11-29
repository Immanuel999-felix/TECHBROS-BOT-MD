const mongoose = require('mongoose');
const { MongoGroup, MongoUser, MongoSetting } = require('../models/mongo.models');

class MongoAdapter {
    constructor(uri) {
        this.uri = uri;
    }

    async connect() {
        await mongoose.connect(this.uri);
        console.log('🍃 [DATABASE] Connected to MongoDB successfully!');
    }

    async getGroup(jid) {
        let doc = await MongoGroup.findOne({ jid });
        if (!doc) doc = await MongoGroup.create({ jid });
        return doc.toObject();
    }

    async updateGroup(jid, data) {
        const doc = await MongoGroup.findOneAndUpdate({ jid }, { $set: data }, { new: true, upsert: true });
        return doc.toObject();
    }

    async getAllGroups() {
        const docs = await MongoGroup.find({}, 'jid');
        return docs.map((d) => d.jid);
    }

    async getUser(jid) {
        let doc = await MongoUser.findOne({ jid });
        if (!doc) doc = await MongoUser.create({ jid });
        return doc.toObject();
    }

    async updateUser(jid, data) {
        const doc = await MongoUser.findOneAndUpdate({ jid }, { $set: data }, { new: true, upsert: true });
        return doc.toObject();
    }

    async getTopUsers(limit = 10) {
        return MongoUser.aggregate([
            { $addFields: { totalWealth: { $add: ['$wallet', '$bank'] } } },
            { $sort: { totalWealth: -1 } },
            { $limit: limit }
        ]);
    }

    async getSetting(key, defaultValue = null) {
        const doc = await MongoSetting.findOne({ key });
        return doc ? doc.value : defaultValue;
    }

    async setSetting(key, value) {
        await MongoSetting.findOneAndUpdate({ key }, { $set: { value } }, { upsert: true });
    }
}

module.exports = MongoAdapter;
