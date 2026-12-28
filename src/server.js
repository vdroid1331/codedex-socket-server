const { createServer } = require("http");

const { PROGRESS_CHANNEL, progressMessageSchema, RUN_RESULT_CHANNEL, runMessageSchema, sendPayloadSchema, SOCKET_EVENTS } = require("codedex-shared/contracts");
const { createLogger, errorHandler, healthHandler, parseBody, requestLogger, requireInternalKey } = require("codedex-shared/server");
const express = require("express");
const Redis = require("ioredis");
const { Server } = require("socket.io");

const { CLIENT_ORIGIN, INTERNAL_API_KEY, PORT, REDIS_HOST, REDIS_PORT } = require("./config");

const logger = createLogger("socket");
const redisConfig = { host: REDIS_HOST, port: REDIS_PORT };

const app = express();
app.use(requestLogger(logger));
app.use(express.json());
const httpServer = createServer(app);

const redisCache = new Redis(redisConfig);
// A connection that has subscribed can't run other commands, so it needs its own
const redisSubscriber = new Redis(redisConfig);
for(const redis of [redisCache, redisSubscriber]) {
    redis.on("error", error => logger.error({ err: error }, "redis"));
}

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
    socket.on(SOCKET_EVENTS.setUserId, async (userId, done) => {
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

redisSubscriber.subscribe(PROGRESS_CHANNEL, RUN_RESULT_CHANNEL).catch(error => logger.error({ err: error }, "could not subscribe to the evaluator"));
redisSubscriber.on('message', async (channel, message) => {
    try {
        if(channel === RUN_RESULT_CHANNEL) {
            const { userId, result } = runMessageSchema.parse(JSON.parse(message));
            await emitToUser(userId, SOCKET_EVENTS.runResult, result);
            return;
        }
        const { userId, ...progress } = progressMessageSchema.parse(JSON.parse(message));
        await emitToUser(userId, SOCKET_EVENTS.progress, progress);
    } catch(error) {
        logger.error({ err: error }, "could not forward a message");
    }
});

app.get('/health', healthHandler({ redis: () => redisCache.ping() }));

// Without the key, anyone could send a user a fake verdict
app.post('/sendPayload', requireInternalKey(INTERNAL_API_KEY), async (req, res) => {
    const { userId, payload } = parseBody(sendPayloadSchema, req.body);

    if(await emitToUser(userId, SOCKET_EVENTS.result, payload)) {
        return res.send("Payload sent successfully");
    }
    return res.status(404).send("User not connected");
});

app.use(errorHandler(logger));

httpServer.listen(PORT, () => logger.info(`Listening on port ${PORT}`));
