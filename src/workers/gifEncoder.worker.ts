/// <reference lib="webworker" />

import { createGifWorkerRuntime, type GifWorkerRequest } from '../engine/export/gifWorkerRuntime';

const ctx: DedicatedWorkerGlobalScope = self as unknown as DedicatedWorkerGlobalScope;

type GifWorkerControlMessage =
  | GifWorkerRequest
  | {
      readonly type: 'ATTACH_FRAME_PORT';
      readonly jobId: number;
      readonly port: MessagePort;
    };

let attachedPort: MessagePort | null = null;
let attachedJobId: number | null = null;
let processingPortFrame = false;

function closeAttachedPort(): void {
  if (!attachedPort) {
    return;
  }
  const port = attachedPort;
  attachedPort = null;
  attachedJobId = null;
  processingPortFrame = false;
  port.onmessage = null;
  port.onmessageerror = null;
  try {
    port.close();
  } catch {
    // Ignore close errors during teardown
  }
}

const runtime = createGifWorkerRuntime({
  postResponse: (message, transfer) => {
    if (attachedPort && attachedJobId === message.jobId) {
      if (message.type === 'FRAME_ENCODED') {
        attachedPort.postMessage(message);
        return;
      }
      if (message.type === 'ERROR' && processingPortFrame) {
        attachedPort.postMessage(message);
        ctx.postMessage(message);
        closeAttachedPort();
        return;
      }
      if (message.type === 'COMPLETE' || message.type === 'CANCELLED') {
        closeAttachedPort();
      }
    }
    if (transfer && transfer.length > 0) {
      ctx.postMessage(message, transfer);
    } else {
      ctx.postMessage(message);
    }
  },
});

ctx.onmessage = (event: MessageEvent<GifWorkerControlMessage>) => {
  const data = event.data as unknown;
  if (
    typeof data === 'object' &&
    data !== null &&
    (data as { type?: unknown }).type === 'ATTACH_FRAME_PORT'
  ) {
    const msg = data as { jobId?: unknown; port?: unknown };
    if (
      typeof msg.jobId !== 'number' ||
      !Number.isInteger(msg.jobId) ||
      msg.jobId < 0 ||
      !(msg.port instanceof MessagePort)
    ) {
      ctx.postMessage({
        type: 'ERROR',
        jobId: typeof msg.jobId === 'number' && Number.isInteger(msg.jobId) ? msg.jobId : -1,
        code: 'INVALID_MESSAGE',
        message: 'ATTACH_FRAME_PORT payload is invalid.',
      });
      return;
    }

    closeAttachedPort();
    const port = msg.port;
    const expectedJobId = msg.jobId;
    attachedPort = port;
    attachedJobId = expectedJobId;

    port.onmessage = (portEvent: MessageEvent<unknown>) => {
      const frameMsg = portEvent.data as { type?: unknown; jobId?: unknown } | null;
      if (!frameMsg || typeof frameMsg !== 'object' || frameMsg.jobId !== expectedJobId) {
        // Ignore stale frame messages belonging to other jobs
        return;
      }
      processingPortFrame = true;
      try {
        runtime.handleMessage(frameMsg);
      } finally {
        processingPortFrame = false;
      }
    };

    port.onmessageerror = () => {
      closeAttachedPort();
      runtime.reset();
      ctx.postMessage({
        type: 'ERROR',
        jobId: expectedJobId,
        code: 'INVALID_MESSAGE',
        message: 'GIF encoder worker failed to deserialize a relayed frame message.',
      });
    };
    return;
  }

  runtime.handleMessage(data);
};

ctx.onmessageerror = () => {
  closeAttachedPort();
  runtime.reset();
  ctx.postMessage({
    type: 'ERROR',
    jobId: -1,
    code: 'INVALID_MESSAGE',
    message: 'GIF encoder worker could not deserialize an incoming message.',
  });
};
