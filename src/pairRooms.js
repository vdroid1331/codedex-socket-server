const { randomBytes } = require("node:crypto");

const { MAX_PAIR_UPDATE, PAIR_DOCUMENT, PAIR_ROOM_HOURS } = require("codedex-shared/contracts");
const { BadRequestError, ForbiddenError, NotFoundError, TooManyRequestsError } = require("codedex-shared/server");
const Y = require("yjs");

const SECONDS = PAIR_ROOM_HOURS * 60 * 60;
const MAX_ROOMS_PER_HOUR = 20;
const MAX_BYTES = 2 * 1024 * 1024;
const MERGE_AFTER = 200; // updates, which are about as many typed letters
const LOCK_MS = 10000;

const roomKey = id => `pair:room:${id}`;
const updatesKey = id => `pair:updates:${id}`;

/**
 * The code of the rooms. It lives in Redis as a list of changes, so a restart loses nothing.
 * Yjs merges them to the same text in any order, on every side.
 */
class PairRooms {
    constructor({ redis }) {
        this.redis = redis;
    }

    async create(userId, { problemId, language, code }) {
        const countKey = `pair:created:${userId}`;
        const [[, count]] = await this.redis.multi().incr(countKey).expire(countKey, 3600, "NX").exec();
        if(count > MAX_ROOMS_PER_HOUR) throw new TooManyRequestsError("You have opened many rooms. Please wait a while.");

        // Made here and not in a browser, so that the first text is there only once
        const doc = new Y.Doc();
        for(const [name, text] of Object.entries(code)) doc.getText(PAIR_DOCUMENT.code(name)).insert(0, text);
        doc.getMap(PAIR_DOCUMENT.room).set("language", language);
        const state = Buffer.from(Y.encodeStateAsUpdate(doc));

        const room = { id: randomBytes(16).toString("base64url"), problemId, ownerId: userId };
        await this.redis.multi()
            .hset(roomKey(room.id), { problemId, ownerId: userId, bytes: state.length }).expire(roomKey(room.id), SECONDS)
            .rpush(updatesKey(room.id), state).expire(updatesKey(room.id), SECONDS)
            .exec();
        return room;
    }

    async get(id) {
        const { problemId, ownerId } = await this.redis.hgetall(roomKey(id));
        if(!problemId) throw new NotFoundError("Room", id);
        return { id, problemId, ownerId };
    }

    async getState(id) {
        return merge(await this.redis.lrangeBuffer(updatesKey(id), 0, -1));
    }

    async addUpdate(id, update) {
        if(!(update instanceof Uint8Array) || update.length > MAX_PAIR_UPDATE || !isUpdate(update)) throw new BadRequestError("This is not a change to the code");
        if(Number(await this.redis.hget(roomKey(id), "bytes")) + update.length > MAX_BYTES) {
            await this.#compact(id);
            if(Number(await this.redis.hget(roomKey(id), "bytes")) + update.length > MAX_BYTES) throw new BadRequestError("There is too much code in this room");
        }
        // Not if the room was closed in the meantime
        const length = await this.redis.rpushx(updatesKey(id), Buffer.from(update));
        if(length === 0) throw new NotFoundError("Room", id);
        await this.redis.multi().hincrby(roomKey(id), "bytes", update.length).expire(roomKey(id), SECONDS).expire(updatesKey(id), SECONDS).exec();
        if(length >= MERGE_AFTER) await this.#compact(id);
    }

    async remove(userId, id) {
        const { ownerId } = await this.get(id);
        if(ownerId !== userId) throw new ForbiddenError("Only who opened the room can close it");
        await this.redis.del(roomKey(id), updatesKey(id));
    }

    /** Replaces the changes so far with a single one. New ones can arrive at the end while this runs. */
    async #compact(id) {
        const lock = `pair:lock:${id}`;
        if(!await this.redis.set(lock, "1", "PX", LOCK_MS, "NX")) return;
        try {
            const updates = await this.redis.lrangeBuffer(updatesKey(id), 0, -1);
            if(updates.length < 2) return;
            const state = merge(updates);
            const before = updates.reduce((sum, { length }) => sum + length, 0);
            const last = updates.length - 1;
            await this.redis.multi().lset(updatesKey(id), last, state).ltrim(updatesKey(id), last, -1).exec();
            if(await this.redis.exists(roomKey(id))) await this.redis.hincrby(roomKey(id), "bytes", state.length - before);
        } finally {
            await this.redis.del(lock);
        }
    }
}

/** With a document, because that forgets deleted text. */
function merge(updates) {
    const doc = new Y.Doc();
    doc.transact(() => updates.forEach(update => Y.applyUpdate(doc, update)));
    return Buffer.from(Y.encodeStateAsUpdate(doc));
}

function isUpdate(bytes) {
    try {
        Y.applyUpdate(new Y.Doc(), bytes);
        return true;
    } catch {
        return false;
    }
}

module.exports = PairRooms;
