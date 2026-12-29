const { createPairSchema, joinPairSchema, MAX_PAIR_MEMBERS, PAIR_EVENTS, pairResultSchema } = require("codedex-shared/contracts");
const { BadRequestError, ConflictError, parseBody, toErrorResponse, TooManyRequestsError } = require("codedex-shared/server");

const MAX_AWARENESS = 16 * 1024;
/** Changes and cursors of one browser. Fast typing makes about 20 a second. */
const MAX_MESSAGES = 1000;
const WINDOW_MS = 10000;

const nameOf = roomId => `pair:${roomId}`;

/**
 * Rooms where users write code together. Whoever has the link can join.
 * Who is in a room is only known to this process, like everything about connections.
 */
function addPairing(io, { rooms, logger }) {
    const membersOf = roomId => [...io.sockets.adapter.rooms.get(nameOf(roomId)) ?? []].map(id => io.sockets.sockets.get(id)).filter(Boolean);
    const describe = ({ data: { user, pair } }) => ({ userId: user.id, username: user.username, clientId: pair.clientId });
    const tellMembers = roomId => io.to(nameOf(roomId)).emit(PAIR_EVENTS.members, membersOf(roomId).map(describe));

    function leave(socket) {
        const { pair } = socket.data;
        if(!pair) return;
        delete socket.data.pair;
        socket.leave(nameOf(pair.roomId));
        tellMembers(pair.roomId);
    }

    io.on("connection", socket => {
        const { user } = socket.data;
        let [count, windowStart] = [0, 0];

        /** Every event gets an answer: { data } or { error }. */
        const on = (event, handle) => socket.on(event, async (payload, answer) => {
            const reply = typeof answer === "function" ? answer : () => {};
            try {
                reply({ data: await handle(payload) ?? null });
            } catch(error) {
                const { body, unexpected } = toErrorResponse(error);
                if(unexpected) logger.error({ err: error, event }, "pairing failed");
                reply({ error: body.message });
            }
        });
        /** The room this browser is in. */
        const room = () => {
            if(!socket.data.pair) throw new ConflictError("You are not in a room");
            const now = Date.now();
            if(now - windowStart > WINDOW_MS) [count, windowStart] = [0, now];
            if(++count > MAX_MESSAGES) throw new TooManyRequestsError();
            return socket.data.pair.roomId;
        };

        on(PAIR_EVENTS.create, payload => rooms.create(user.id, parseBody(createPairSchema, payload)));

        on(PAIR_EVENTS.join, async payload => {
            const { roomId, clientId } = parseBody(joinPairSchema, payload);
            const found = await rooms.get(roomId);
            leave(socket);
            for(const member of membersOf(roomId)) {
                if(member.data.pair.clientId !== clientId) continue;
                // After a short break, the old connection of the same tab can still be there
                if(member.data.user.id !== user.id) throw new ConflictError("Please try again");
                leave(member);
            }
            if(membersOf(roomId).length >= MAX_PAIR_MEMBERS) throw new ConflictError(`Only ${MAX_PAIR_MEMBERS} can be in a room`);
            // Before reading the code, so that no change is missed. Getting one twice does no harm
            socket.data.pair = { roomId, clientId };
            socket.join(nameOf(roomId));
            try {
                const state = await rooms.getState(roomId);
                tellMembers(roomId);
                return { room: found, state, members: membersOf(roomId).map(describe) };
            } catch(error) {
                leave(socket);
                throw error;
            }
        });

        on(PAIR_EVENTS.leave, () => leave(socket));

        on(PAIR_EVENTS.end, async () => {
            const roomId = room();
            await rooms.remove(user.id, roomId);
            io.to(nameOf(roomId)).emit(PAIR_EVENTS.ended);
            for(const member of membersOf(roomId)) {
                delete member.data.pair;
                member.leave(nameOf(roomId));
            }
        });

        on(PAIR_EVENTS.update, async update => {
            const roomId = room();
            await rooms.addUpdate(roomId, update);
            socket.to(nameOf(roomId)).emit(PAIR_EVENTS.update, update);
        });

        on(PAIR_EVENTS.awareness, update => {
            const roomId = room();
            if(!(update instanceof Uint8Array) || update.length > MAX_AWARENESS) throw new BadRequestError("This is not a cursor");
            socket.to(nameOf(roomId)).emit(PAIR_EVENTS.awareness, update);
        });

        on(PAIR_EVENTS.result, payload => {
            const roomId = room();
            // The name comes from here, so nobody can pretend to be someone else
            socket.to(nameOf(roomId)).emit(PAIR_EVENTS.result, { ...parseBody(pairResultSchema, payload), username: user.username });
        });

        // "disconnecting" is still in the room, so the others would see it there
        socket.on("disconnect", () => leave(socket));
    });
}

module.exports = addPairing;
