# CodeDex socket service

Pushes live progress, verdicts, the results of runs, AI feedback and notifications to the browser over Socket.io. [codedex-infra](https://github.com/vdroid1331/codedex-infra) explains how to run it with the other services.

- Progress comes from the evaluator, over the Redis pub/sub channel `submission:progress`.
- Results of runs come from the evaluator too, over `run:result`.
- Notifications come from the auth service, over `notification:new`.
- AI feedback comes from the AI service, over `ai:result`.
- Verdicts come from the submission service, through `POST /sendPayload`, which needs a service token.

A browser sends its access token when it connects, and gets what belongs to that user, in every open tab. When the token runs out, the connection is closed and the browser opens a new one with a new token.

This works with one instance. With several, Socket.io needs its Redis adapter, also for the members of a room.

## Rooms

Users can write code together. A room has a problem and up to 5 members, and everyone who is logged in and has its link can join.

- The code is a [Yjs](https://github.com/yjs/yjs) document: changes that are made at the same time merge to the same text everywhere, also after someone had no connection.
- Redis keeps it as a list of changes, which are merged into one now and then. So a restart loses nothing. A room is gone 24 hours after its last change, or when its owner closes it.
- `pair:*` events of the browser get an answer with either `data` or `error`. The server adds the username to what members share, so nobody can pretend to be someone else.
- A room can have 2 MB, and a user can open 20 in an hour.

The event names and message formats are in [codedex-shared](https://github.com/vdroid1331/codedex-shared).

## Run it

You need Node.js 24, Redis and the [auth service](https://github.com/vdroid1331/codedex-auth-service).

    npm install
    cp .env.example .env
    npm start

Fill in `INTERNAL_API_KEY` in `.env` first, with the same value as in the problem and submission services. `CLIENT_ORIGIN` is the address the browser opens the app on. `npm run lint` checks the code, and `GET /health` tells whether Redis can be reached. `npm test` skips the tests of rooms unless it gets a Redis **that it may empty**:

    TEST_REDIS_PORT=6379 npm test
