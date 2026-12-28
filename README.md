# CodeDex socket service

Pushes live progress and verdicts to the browser over Socket.io. [codedex-infra](https://github.com/vdroid1331/codedex-infra) explains how to run it with the other services.

- Progress comes from the evaluator, over the Redis pub/sub channel `submission:progress`.
- Verdicts come from the submission service, through `POST /sendPayload`, which needs the internal key.

The event names and message formats are in [codedex-shared](https://github.com/vdroid1331/codedex-shared).
