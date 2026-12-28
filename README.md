# CodeDex socket service

Pushes live progress, verdicts and the results of runs to the browser over Socket.io. [codedex-infra](https://github.com/vdroid1331/codedex-infra) explains how to run it with the other services.

- Progress comes from the evaluator, over the Redis pub/sub channel `submission:progress`.
- Results of runs come from the evaluator too, over `run:result`.
- Verdicts come from the submission service, through `POST /sendPayload`, which needs the internal key.

The event names and message formats are in [codedex-shared](https://github.com/vdroid1331/codedex-shared).

## Run it

You need Node.js 24 and Redis.

    npm install
    cp .env.example .env
    npm start

Fill in `INTERNAL_API_KEY` in `.env` first, with the same value as in the problem and submission services. `CLIENT_ORIGIN` is the address the browser opens the app on. `npm run lint` checks the code, and `GET /health` tells whether Redis can be reached.
