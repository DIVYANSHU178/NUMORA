/// <reference lib="webworker" />

import {
  createGlyphRasterWorkerRuntime,
  type GlyphRasterWorkerRequest,
} from '../engine/typography/glyphRasterRuntime';

const ctx: DedicatedWorkerGlobalScope = self as unknown as DedicatedWorkerGlobalScope;

const runtime = createGlyphRasterWorkerRuntime({
  postResponse: (message, transfer) => {
    if (transfer && transfer.length > 0) {
      ctx.postMessage(message, transfer);
    } else {
      ctx.postMessage(message);
    }
  },
});

ctx.onmessage = (event: MessageEvent<GlyphRasterWorkerRequest>) => {
  runtime.handleMessage(event.data);
};
