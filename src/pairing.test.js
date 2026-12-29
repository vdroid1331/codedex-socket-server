// Needs a Redis that may be emptied: see README.md
const assert = require("node:assert");
const { once } = require("node:events");
const { createServer } = require("node:http");
const { test } = require("node:test");

const { PAIR_DOCUMENT, PAIR_EVENTS } = require("codedex-shared/contracts");
const Redis = require("ioredis");
const { io: connect } = require("socket.io-client");
const Y = require("yjs");

const addPairing = require("./pairing");
const PairRooms = require("./pairRooms");
const createRealtime = require("./realtime");

const PORT = process.env.TEST_REDIS_PORT;
const authenticate = async header => {
    const id = header.replace("Bearer ", "");
    return { id, username: id.toUpperCase(), expiresAt: Date.now() + 60000 };
};

test("pair programming", { skip: !PORT && "set TEST_REDIS_PORT" }, async t => {
    const redis = new Redis({ host: "127.0.0.1", port: Number(PORT), db: 2 });
    const httpServer = createServer();
    const { io } = createRealtime(httpServer, { authenticate, origin: "*" });
    addPairing(io, { rooms: new PairRooms({ redis }), logger: { error: ({ err }) => { throw err; } } });
    const clients = [];

    t.before(async () => {
        await redis.flushdb();
        await new Promise(resolve => httpServer.listen(0, "127.0.0.1", resolve));
    });
    t.after(async () => {
        clients.forEach(client => client.disconnect());
        await io.close();
        await redis.flushdb();
        await redis.quit();
    });

    const START = { problemId: "a".repeat(24), language: "PYTHON", code: { PYTHON: "pass", C: "int x;" } };
    async function open(token) {
        const client = connect(`http://127.0.0.1:${httpServer.address().port}`, { auth: { token }, forceNew: true });
        clients.push(client);
        await once(client, "connect");
        return client;
    }
    const send = (client, event, payload) => client.timeout(3000).emitWithAck(event, payload);

    /** A browser with the document of a room, that sends its own changes. */
    async function enter(token, roomId, doc = new Y.Doc()) {
        const client = await open(token);
        client.on(PAIR_EVENTS.update, update => Y.applyUpdate(doc, new Uint8Array(update), "server"));
        const { data, error } = await send(client, PAIR_EVENTS.join, { roomId, clientId: doc.clientID });
        if(error) return { client, error };
        Y.applyUpdate(doc, new Uint8Array(data.state), "server");
        const sent = [];
        doc.on("update", (update, origin) => origin !== "server" && sent.push(send(client, PAIR_EVENTS.update, update)));
        const text = doc.getText(PAIR_DOCUMENT.code("PYTHON"));
        return { client, doc, text, members: data.members, room: data.room, settle: async () => { await Promise.all(sent); await new Promise(resolve => setTimeout(resolve, 50)); } };
    }
    const create = async token => (await send(await open(token), PAIR_EVENTS.create, START)).data.id;

    await t.test("typing at the same time gives the same text everywhere, also for who comes later", async () => {
        const id = await create("ann");
        const [ann, bob] = [await enter("ann", id), await enter("bob", id)];
        assert.deepStrictEqual([ann.room.ownerId, ann.room.problemId, ann.text.toString()], ["ann", START.problemId, "pass"]);
        assert.deepStrictEqual(bob.members.map(({ username }) => username), ["ANN", "BOB"]);
        assert.strictEqual(bob.doc.getMap(PAIR_DOCUMENT.room).get("language"), "PYTHON");
        ann.text.insert(0, "one ");
        bob.text.insert(4, " two");
        for(let i = 0; i < 250; i++) (i % 2 ? ann : bob).text.insert(0, "x"); // enough to be merged
        await Promise.all([ann.settle(), bob.settle()]);

        const cat = await enter("cat", id);
        assert.strictEqual(ann.text.length, 4 + 4 + 4 + 250);
        assert.deepStrictEqual([bob.text.toString(), cat.text.toString()], [ann.text.toString(), ann.text.toString()]);
        assert.ok(await redis.llen(`pair:updates:${id}`) < 200);
        const stored = (await redis.lrangeBuffer(`pair:updates:${id}`, 0, -1)).reduce((sum, { length }) => sum + length, 0);
        assert.strictEqual(Number(await redis.hget(`pair:room:${id}`, "bytes")), stored);
        assert.ok(await redis.ttl(`pair:updates:${id}`) > 80000);
    });

    await t.test("the others see who is there, cursors and results, with names from the server", async () => {
        const id = await create("ann");
        const [ann, bob] = [await enter("ann", id), await enter("bob", id)];
        const outsider = await open("eve");
        outsider.onAny(event => assert.fail(event));
        const seen = [once(ann.client, PAIR_EVENTS.awareness), once(ann.client, PAIR_EVENTS.result)];
        await send(bob.client, PAIR_EVENTS.awareness, new Uint8Array([1, 2]));
        const result = { submissionId: "1", problemId: START.problemId, language: "PYTHON", status: "AC" };
        assert.strictEqual((await send(bob.client, PAIR_EVENTS.result, { kind: "submission", result, username: "ANN" })).error, undefined);
        const [[cursor], [shared]] = await Promise.all(seen);
        assert.deepStrictEqual([...cursor], [1, 2]);
        assert.deepStrictEqual([shared.username, shared.result.status], ["BOB", "AC"]);

        const left = once(ann.client, PAIR_EVENTS.members);
        bob.client.disconnect();
        assert.deepStrictEqual((await left)[0].map(({ userId }) => userId), ["ann"]);
        assert.strictEqual((await send(outsider, PAIR_EVENTS.update, new Uint8Array([0, 0]))).error, "You are not in a room");
    });

    await t.test("refuses what is broken, and more than five", async () => {
        const id = await create("ann");
        const ann = await enter("ann", id);
        for(const payload of [undefined, "text", new Uint8Array([9, 9, 9]), new Uint8Array(300 * 1024)]) {
            assert.strictEqual((await send(ann.client, PAIR_EVENTS.update, payload)).error, "This is not a change to the code");
        }
        assert.ok((await send(ann.client, PAIR_EVENTS.create, { ...START, code: {} })).error);
        assert.ok((await send(ann.client, PAIR_EVENTS.join, { roomId: "short", clientId: 1 })).error);
        assert.match((await enter("bob", "a".repeat(22))).error, /not found|No /i);
        for(const name of ["b", "c", "d", "e"]) assert.strictEqual((await enter(name, id)).error, undefined);
        assert.strictEqual((await enter("f", id)).error, "Only 5 can be in a room");
        // The same tab with a new connection takes its old place
        assert.strictEqual((await enter("ann", id, ann.doc)).members.length, 5);
    });

    await t.test("only the owner closes a room, and then it is gone", async () => {
        const id = await create("ann");
        const [ann, bob] = [await enter("ann", id), await enter("bob", id)];
        assert.strictEqual((await send(bob.client, PAIR_EVENTS.end)).error, "Only who opened the room can close it");
        const ended = once(bob.client, PAIR_EVENTS.ended);
        assert.strictEqual((await send(ann.client, PAIR_EVENTS.end)).error, undefined);
        await ended;
        assert.strictEqual((await send(bob.client, PAIR_EVENTS.update, new Uint8Array([0, 0]))).error, "You are not in a room");
        assert.ok((await enter("bob", id)).error);
        assert.deepStrictEqual(await redis.keys(`pair:*${id}`), []);
    });
});
