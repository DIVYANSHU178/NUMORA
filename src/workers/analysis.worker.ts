/// <reference lib="webworker" />
import { createAnalysisWorkerRuntime } from '../engine/portrait/analysisRunner';
import type { AnalysisWorkerRequest, AnalysisWorkerResponse } from '../types/worker-messages';

const runtime = createAnalysisWorkerRuntime({
  postResponse: (message: AnalysisWorkerResponse, transfer: Transferable[] = []) => {
    self.postMessage(message, { transfer });
  },
});

// Audit-only instrumentation: exposes existing runtime read-only to worker-scoped verification.
(self as unknown as { __numoraAnalysisRuntime?: typeof runtime }).__numoraAnalysisRuntime = runtime;

self.addEventListener('message', (event: MessageEvent<AnalysisWorkerRequest>) => {
  void runtime.handleMessage(event.data);
});
