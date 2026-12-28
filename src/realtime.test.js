const assert = require("node:assert");
const { once } = require("node:events");
const { createServer } = require("node:http");
const { after, before, test } = require("node:test");

const { io: connect } = require("socket.io-client");

const createRealtime = require("./realtime");

// Tokens here look like "ann" or "ann:100", which runs out after 100 ms
async function authenticate(header) {
    const [id, ms = "60000"] = header.replace("Bearer ", "").split(":");
    if(!["ann", "bob"].includes(id)) throw new Error("Please log in");
    return { id, expiresAt: Date.now() + Number(ms) };
}

const httpServer = createServer();
const { io, emitToUser } = createRealtime(httpServer, { authenticate, origin: "*" });
const clients = [];

function open(auth) {
    const client = connect(`http://127.0.0.1:${httpServer.address().port}`, { auth, forceNew: true, reconnectionDelay: 10 });
    clients.push(client);
    return client;
}

before(() => new Promise(resolve => httpServer.listen(0, "127.0.0.1", resolve)));
after(() => {
    clients.forEach(client => client.disconnect());
    return io.close();
});

test("refuses connections without a valid token", async () => {
    for(const auth of [undefined, {}, { token: "eve" }, { token: { id: "ann" } }]) {
        const [error] = await once(open(auth), "connect_error");
        assert.strictEqual(error.message, "Please log in");
    }
});

test("results reach all tabs of their user, and nobody else", async () => {
    const [tab1, tab2, bob] = [open({ token: "ann" }), open({ token: "ann" }), open({ token: "bob" })];
    await Promise.all([tab1, tab2, bob].map(client => once(client, "connect")));
    const received = [];
    bob.on("result", payload => received.push(payload));
    bob.emit("setUserId", "ann"); // how it worked before there were tokens

    const arrived = Promise.all([once(tab1, "result"), once(tab2, "result")]);
    assert.strictEqual(emitToUser("ann", "result", "for ann"), true);
    assert.deepStrictEqual(await arrived, [["for ann"], ["for ann"]]);
    const own = once(bob, "result");
    emitToUser("bob", "result", "for bob");
    await own;
    assert.deepStrictEqual(received, ["for bob"]);
    assert.strictEqual(emitToUser("nobody", "result", ""), false);
});

test("a connection ends with its token, and comes back with a new one", async () => {
    let logins = 0;
    const client = open(callback => callback({ token: logins++ ? "ann" : "ann:100" }));
    await once(client, "connect");
    await once(client, "disconnect");
    await once(client, "connect");
    assert.strictEqual(logins, 2);
});
