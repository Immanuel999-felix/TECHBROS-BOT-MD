class OutgoingQueue {
    constructor() {
        this.queue = [];
        this.processing = false;
        this.minDelay = 600;
        this.maxDelay = 1400;
    }

    getRandomDelay() {
        return Math.floor(Math.random() * (this.maxDelay - this.minDelay + 1)) + this.minDelay;
    }

    sleep(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    enqueue(sock, jid, content, options = {}, simulateTyping = true) {
        return new Promise((resolve, reject) => {
            this.queue.push({
                sock,
                jid,
                content,
                options,
                simulateTyping,
                resolve,
                reject,
                retries: 0
            });
            this.processQueue();
        });
    }

    async processQueue() {
        if (this.processing || this.queue.length === 0) return;
        this.processing = true;

        while (this.queue.length > 0) {
            const task = this.queue.shift();
            try {
                if (task.simulateTyping) {
                    await task.sock.presenceSubscribe(task.jid).catch(() => {});
                    await task.sock.sendPresenceUpdate('composing', task.jid).catch(() => {});
                    await this.sleep(this.getRandomDelay());
                    await task.sock.sendPresenceUpdate('paused', task.jid).catch(() => {});
                }

                const result = await task.sock.sendMessage(task.jid, task.content, task.options);
                task.resolve(result);
            } catch (error) {
                if (task.retries < 2) {
                    task.retries++;
                    this.queue.unshift(task);
                    await this.sleep(1500);
                } else {
                    task.reject(error);
                }
            }

            await this.sleep(300);
        }

        this.processing = false;
    }
}

module.exports = new OutgoingQueue();
