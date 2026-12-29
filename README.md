# CodeDex socket service

Pushes live progress, verdicts, the results of runs and notifications to the browser over Socket.io. [codedex-infra](https://github.com/vdroid1331/codedex-infra) explains how to run it with the other services.

- Progress comes from the evaluator, over the Redis pub/sub channel `submission:progress`.
- Results of runs come from the evaluator too, over `run:result`.
- Notifications come from the auth service, over `notification:new`.
- Verdicts come from the submission service, through `POST /sendPayload`, which needs a service token.

A browser sends its access token when it connects, and gets what belongs to that user, in every open tab. When the token runs out, the connection is closed and the browser opens a new one with a new token.

This works with one instance. With several, Socket.io needs its Redis adapter.

The event names and message formats are in [codedex-shared](https://github.com/vdroid1331/codedex-shared).

## Run it

You need Node.js 24, Redis and the [auth service](https://github.com/vdroid1331/codedex-auth-service).

    npm install
    cp .env.example .env
    npm start

Fill in `INTERNAL_API_KEY` in `.env` first, with the same value as in the problem and submission services. `CLIENT_ORIGIN` is the address the browser opens the app on. `npm test` and `npm run lint` check the code, and `GET /health` tells whether Redis can be reached.
