const mongoose = require('mongoose');

const GroupSchema = new mongoose.Schema({
    jid: { type: String, required: true, unique: true },
    antilink: { type: Boolean, default: false },
    antilinkAction: { type: String, default: 'delete' },
    welcome: { type: Boolean, default: false },
    welcomeText: { type: String, default: 'Welcome @user to *@group*! Please read the group rules.' },
    goodbye: { type: Boolean, default: false },
    goodbyeText: { type: String, default: 'Goodbye @user, we will miss you!' },
    antidelete: { type: Boolean, default: true },
    warns: { type: Object, default: {} }
});

const UserSchema = new mongoose.Schema({
    jid: { type: String, required: true, unique: true },
    name: { type: String, default: 'User' },
    banned: { type: Boolean, default: false },
    xp: { type: Number, default: 0 },
    level: { type: Number, default: 1 },
    wallet: { type: Number, default: 500 },
    bank: { type: Number, default: 0 },
    lastDaily: { type: Number, default: 0 },
    commandsUsed: { type: Number, default: 0 }
});

const BotSettingSchema = new mongoose.Schema({
    key: { type: String, required: true, unique: true },
    value: { type: mongoose.Schema.Types.Mixed }
});

module.exports = {
    MongoGroup: mongoose.model('Group', GroupSchema),
    MongoUser: mongoose.model('User', UserSchema),
    MongoSetting: mongoose.model('BotSetting', BotSettingSchema)
};
