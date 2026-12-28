/// <reference lib="webworker" />

import { type ExportRenderWorkerRequest } from '../engine/export/exportRenderWorkerProtocol';
import { createExportRenderWorkerRuntime } from '../engine/export/exportRenderWorkerRuntime';

const ctx: DedicatedWorkerGlobalScope = self as unknown as DedicatedWorkerGlobalScope;

const runtime = createExportRenderWorkerRuntime({
  postResponse: (message, transfer) => {
    if (transfer && transfer.length > 0) {
      ctx.postMessage(message, transfer);
    } else {
      ctx.postMessage(message);
    }
  },
});

ctx.onmessage = (event: MessageEvent<ExportRenderWorkerRequest>) => {
  try {
    runtime.handleMessage(event.data);
  } catch (err) {
    ctx.postMessage({
      type: 'ERROR',
      jobId: runtime.getActiveJobId() ?? -1,
      code: 'INTERNAL_ERROR',
      message: err instanceof Error ? err.message : 'Unexpected export render worker exception.',
    });
  }
};

ctx.onmessageerror = () => {
  runtime.dispose();
  ctx.postMessage({
    type: 'ERROR',
    jobId: runtime.getActiveJobId() ?? -1,
    code: 'INVALID_MESSAGE',
    message: 'Export render worker could not deserialize an incoming message.',
  });
};
