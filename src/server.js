const express = require("express");
const { createServer } = require("http");
const { Server } = require("socket.io");
const Redis = require('ioredis');
require('dotenv').config();

const PORT = process.env.PORT || 3003;
const CLIENT_ORIGIN = process.env.CLIENT_ORIGIN || "http://localhost:5173";
const INTERNAL_API_KEY = process.env.INTERNAL_API_KEY;
const redisConfig = {
    host: process.env.REDIS_HOST || '127.0.0.1',
    port: process.env.REDIS_PORT || 6379
};

// The evaluator publishes live progress here
const PROGRESS_CHANNEL = 'submission:progress';

const app = express();
app.use(express.json());
const httpServer = createServer(app);

const redisCache = new Redis(redisConfig);
// A connection that has subscribed can't run other commands, so it needs its own
const redisSubscriber = new Redis(redisConfig);

const io = new Server(httpServer, { 
    cors: {
        origin: CLIENT_ORIGIN,
        methods: ["GET", "POST"]
    }
});

const socketKey = (userId) => `socket:${userId}`;

/**
 * Sends an event to one user. Returns false if the user is not connected.
 */
async function emitToUser(userId, event, payload) {
    const socketId = await redisCache.get(socketKey(userId));
    if(!socketId) return false;
    io.to(socketId).emit(event, payload);
    return true;
}

io.on("connection", (socket) => {
    // TODO: take the user from a verified token once there is a login (phase 2)
    socket.on("setUserId", async (userId, done) => {
        if(typeof userId !== 'string' || !userId) return;
        socket.data.userId = userId;
        await redisCache.set(socketKey(userId), socket.id);
        if(typeof done === 'function') done();
    });

    socket.on("disconnect", async () => {
        const { userId } = socket.data;
        // The user may already have reconnected with a new socket
        if(userId && await redisCache.get(socketKey(userId)) === socket.id) {
            await redisCache.del(socketKey(userId));
        }
    });
});

redisSubscriber.subscribe(PROGRESS_CHANNEL).catch(error => console.log("Could not subscribe to progress", error));
redisSubscriber.on('message', async (channel, message) => {
    try {
        const { userId, ...progress } = JSON.parse(message);
        await emitToUser(userId, 'submissionProgress', progress);
    } catch(error) {
        console.log("Could not forward progress", error);
    }
});

app.get('/health', (req, res) => res.json({ status: 'ok' }));

app.post('/sendPayload', async (req, res) => {
    // Without this check, anyone could send a user a fake verdict
    if(!INTERNAL_API_KEY || req.get('x-internal-key') !== INTERNAL_API_KEY) {
        return res.status(401).send("Unauthorized");
    }

    const { userId, payload } = req.body || {};
    if(!userId || !payload) {
        return res.status(400).send("Invalid request");
    }

    if(await emitToUser(userId, 'submissionPayloadResponse', payload)) {
        return res.send("Payload sent successfully");
    }
    return res.status(404).send("User not connected");
});

httpServer.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`);
});
