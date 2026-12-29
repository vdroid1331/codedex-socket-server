const { createServer } = require("http");

const {
    AI_RESULT_CHANNEL, aiMessageSchema, NOTIFICATION_CHANNEL, notificationMessageSchema, PROGRESS_CHANNEL, progressMessageSchema, RUN_RESULT_CHANNEL, runMessageSchema, sendPayloadSchema, SOCKET_EVENTS
} = require("codedex-shared/contracts");
const { createAuthenticator, createLogger, errorHandler, healthHandler, parseBody, requestLogger, requireServiceToken } = require("codedex-shared/server");
const express = require("express");
const Redis = require("ioredis");

const { AUTH_SERVICE_URL, CLIENT_ORIGIN, INTERNAL_API_KEY, PORT, REDIS_HOST, REDIS_PORT } = require("./config");
const addPairing = require("./pairing");
const PairRooms = require("./pairRooms");
const createRealtime = require("./realtime");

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

const authenticate = createAuthenticator({ keys: `${AUTH_SERVICE_URL}/.well-known/jwks.json`, redis: redisCache });
const { io, emitToUser } = createRealtime(httpServer, { authenticate, origin: CLIENT_ORIGIN });
addPairing(io, { rooms: new PairRooms({ redis: redisCache }), logger });

redisSubscriber.subscribe(PROGRESS_CHANNEL, RUN_RESULT_CHANNEL, NOTIFICATION_CHANNEL, AI_RESULT_CHANNEL).catch(error => logger.error({ err: error }, "could not subscribe"));
redisSubscriber.on('message', async (channel, message) => {
    try {
        if(channel === RUN_RESULT_CHANNEL) {
            const { userId, result } = runMessageSchema.parse(JSON.parse(message));
            emitToUser(userId, SOCKET_EVENTS.runResult, result);
            return;
        }
        if(channel === NOTIFICATION_CHANNEL) {
            const { userId, notification } = notificationMessageSchema.parse(JSON.parse(message));
            emitToUser(userId, SOCKET_EVENTS.notification, notification);
            return;
        }
        if(channel === AI_RESULT_CHANNEL) {
            const { userId, feedback } = aiMessageSchema.parse(JSON.parse(message));
            emitToUser(userId, SOCKET_EVENTS.aiResult, feedback);
            return;
        }
        const { userId, ...progress } = progressMessageSchema.parse(JSON.parse(message));
        emitToUser(userId, SOCKET_EVENTS.progress, progress);
    } catch(error) {
        logger.error({ err: error }, "could not forward a message");
    }
});

app.get('/health', healthHandler({ redis: () => redisCache.ping() }));

// Without the token, anyone could send a user a fake verdict
app.post('/sendPayload', requireServiceToken(INTERNAL_API_KEY, 'socket'), async (req, res) => {
    const { userId, payload } = parseBody(sendPayloadSchema, req.body);

    if(emitToUser(userId, SOCKET_EVENTS.result, payload)) {
        return res.send("Payload sent successfully");
    }
    return res.status(404).send("User not connected");
});

app.use(errorHandler(logger));

httpServer.listen(PORT, () => logger.info(`Listening on port ${PORT}`));
