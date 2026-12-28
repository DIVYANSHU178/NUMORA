/// <reference lib="webworker" />

import { createGifWorkerRuntime, type GifWorkerRequest } from '../engine/export/gifWorkerRuntime';

const ctx: DedicatedWorkerGlobalScope = self as unknown as DedicatedWorkerGlobalScope;

const runtime = createGifWorkerRuntime({
  postResponse: (message, transfer) => {
    if (transfer && transfer.length > 0) {
      ctx.postMessage(message, transfer);
    } else {
      ctx.postMessage(message);
    }
  },
});

ctx.onmessage = (event: MessageEvent<GifWorkerRequest>) => {
  runtime.handleMessage(event.data);
};

ctx.onmessageerror = () => {
  runtime.reset();
  ctx.postMessage({
    type: 'ERROR',
    jobId: -1,
    code: 'INVALID_MESSAGE',
    message: 'GIF encoder worker could not deserialize an incoming message.',
  });
};
