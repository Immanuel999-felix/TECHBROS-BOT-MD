const {
    generateWAMessageFromContent,
    prepareWAMessageMedia,
    proto
} = require('@whiskeysockets/baileys');

async function sendButtons(sock, jid, opts = {}) {
    const {
        title = process.env.BOT_NAME || 'TECHBROS-MD ❄️',
        body = '',
        footer = 'TECHBROS-MD ❄️ | Realest_ice & VIDZ',
        image = null,
        buttons = [],
        quoted = null
    } = opts;

    const sendFallback = async () => {
        const btnLines = buttons.length
            ? '\n\n' + buttons.map(b => b.type === 'url' ? `🔗 *${b.text}:* ${b.url}` : `▸ *${b.text}* → \`${b.id}\``).join('\n')
            : '';
        const fallbackText = `${title ? `*${title}*\n\n` : ''}${body}${btnLines}\n\n_${footer}_`;

        if (image) {
            await sock.sendMessage(jid, { image, caption: fallbackText }, quoted ? { quoted } : {});
        } else {
            await sock.sendMessage(jid, { text: fallbackText }, quoted ? { quoted } : {});
        }
    };

    if (process.env.USE_BUTTONS === 'false' || !buttons.length) {
        await sendFallback();
        return false;
    }

    const nativeButtons = buttons.map((btn) => {
        if (btn.type === 'url') {
            return {
                name: 'cta_url',
                buttonParamsJson: JSON.stringify({
                    display_text: btn.text,
                    url: btn.url,
                    merchant_url: btn.url
                })
            };
        }
        if (btn.type === 'copy') {
            return {
                name: 'cta_copy',
                buttonParamsJson: JSON.stringify({
                    display_text: btn.text,
                    copy_code: btn.code
                })
            };
        }
        return {
            name: 'quick_reply',
            buttonParamsJson: JSON.stringify({
                display_text: btn.text,
                id: btn.id
            })
        };
    });

    try {
        let headerObj = { title, hasMediaAttachment: false };

        if (image) {
            const media = await prepareWAMessageMedia(
                { image },
                { upload: sock.waUploadToServer }
            );
            headerObj = {
                title,
                hasMediaAttachment: true,
                imageMessage: media.imageMessage
            };
        }

        const msg = generateWAMessageFromContent(
            jid,
            {
                viewOnceMessage: {
                    message: {
                        messageContextInfo: {
                            deviceListMetadata: {},
                            deviceListMetadataVersion: 2
                        },
                        interactiveMessage: proto.Message.InteractiveMessage.create({
                            body: proto.Message.InteractiveMessage.Body.create({ text: body }),
                            footer: proto.Message.InteractiveMessage.Footer.create({ text: footer }),
                            header: proto.Message.InteractiveMessage.Header.create(headerObj),
                            nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({
                                buttons: nativeButtons
                            })
                        })
                    }
                }
            },
            quoted ? { quoted } : {}
        );

        await sock.relayMessage(jid, msg.message, {
            messageId: msg.key.id,
            additionalNodes: [
                {
                    tag: 'biz',
                    attrs: {},
                    content: [
                        {
                            tag: 'interactive',
                            attrs: { type: 'native_flow', v: '1' },
                            content: [
                                {
                                    tag: 'native_flow',
                                    attrs: { v: '9', name: 'mixed' }
                                }
                            ]
                        }
                    ]
                }
            ]
        });

        return true;
    } catch (err) {
        console.error('[BUTTONS FALLBACK]:', err.message);
        await sendFallback();
        return false;
    }
}

function extractButtonId(rawMsg) {
    const m = rawMsg?.message || rawMsg;
    if (!m) return '';

    const nativeParams = m.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson;
    if (nativeParams) {
        try {
            const parsed = JSON.parse(nativeParams);
            if (parsed.id) return String(parsed.id);
        } catch (_) {}
    }

    if (m.buttonsResponseMessage?.selectedButtonId) return m.buttonsResponseMessage.selectedButtonId;
    if (m.templateButtonReplyMessage?.selectedId) return m.templateButtonReplyMessage.selectedId;
    if (m.listResponseMessage?.singleSelectReply?.selectedRowId) return m.listResponseMessage.singleSelectReply.selectedRowId;

    return '';
}

module.exports = { sendButtons, extractButtonId };
