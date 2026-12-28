const { Server } = require("socket.io");

const roomOf = (userId) => `user:${userId}`;

/**
 * The connections of all browsers. Each one shows an access token when it connects, which
 * decides whose results it gets. A user can have several, one for each open tab.
 */
function createRealtime(httpServer, { authenticate, origin }) {
    const io = new Server(httpServer, { cors: { origin, methods: ["GET", "POST"] } });

    io.use(async (socket, next) => {
        try {
            const { token } = socket.handshake.auth;
            socket.data.user = await authenticate(`Bearer ${token}`);
            next();
        } catch(error) {
            next(error);
        }
    });

    io.on("connection", (socket) => {
        const { id, expiresAt } = socket.data.user;
        socket.join(roomOf(id));
        // Browsers connect again by themselves, with a new token if they can still get one
        const timer = setTimeout(() => socket.conn.close(), expiresAt - Date.now());
        socket.on("disconnect", () => clearTimeout(timer));
    });

    /** Sends an event to all tabs of a user. Returns false if there are none. */
    function emitToUser(userId, event, payload) {
        const isConnected = io.sockets.adapter.rooms.has(roomOf(userId));
        if(isConnected) io.to(roomOf(userId)).emit(event, payload);
        return isConnected;
    }

    return { io, emitToUser };
}

module.exports = createRealtime;
