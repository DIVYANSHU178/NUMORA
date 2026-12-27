import { describe, expect, it, vi } from 'vitest';
import { createInitialStudioState } from '../../src/state/studioConfig';
import { studioReducer, type StudioAction } from '../../src/state/studioReducer';
import {
  createUploadCoordinator,
  type LocalDecodeOutcome,
} from '../../src/state/uploadCoordinator';
import type { DecodedLocalImageMeta } from '../../src/utils/imageValidation';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeDecodedImage(label: string): DecodedLocalImageMeta {
  return {
    fileName: `${label}.png`,
    mimeType: 'image/png',
    format: 'PNG',
    fileSizeBytes: 2048,
    naturalWidth: 640,
    naturalHeight: 480,
    objectUrl: `blob:numora-${label}`,
  };
}

function createHarness() {
  let state = createInitialStudioState();
  const dispatched: StudioAction[] = [];
  const activeRevokes: string[] = [];
  let committedUrl: string | null = null;

  const dispatch = (action: StudioAction) => {
    dispatched.push(action);
    const next = studioReducer(state, action);
    const nextUrl = next.image?.objectUrl ?? null;
    if (committedUrl && committedUrl !== nextUrl) {
      activeRevokes.push(committedUrl);
    }
    committedUrl = nextUrl;
    state = next;
  };

  return {
    getState: () => state,
    dispatched,
    activeRevokes,
    dispatch,
    unmountProvider: () => {
      if (committedUrl) {
        activeRevokes.push(committedUrl);
        committedUrl = null;
      }
    },
  };
}

describe('Phase 2 async upload race and ObjectURL lifecycle (F-02)', () => {
  it('Scenario A: out-of-order upload completion ignores older A and revokes A URL', async () => {
    const defA = createDeferred<LocalDecodeOutcome>();
    const defB = createDeferred<LocalDecodeOutcome>();
    const staleRevokeSpy = vi.fn();

    const coordinator = createUploadCoordinator({
      decodeImage: (file) => (file.name === 'A.png' ? defA.promise : defB.promise),
      revokeObjectUrl: staleRevokeSpy,
    });
    const harness = createHarness();

    const pA = coordinator.processFile(
      new File(['a'], 'A.png', { type: 'image/png' }),
      harness.dispatch,
    );
    const pB = coordinator.processFile(
      new File(['b'], 'B.png', { type: 'image/png' }),
      harness.dispatch,
    );

    defB.resolve({ ok: true, image: makeDecodedImage('B') });
    await pB;
    expect(harness.getState().image?.fileName).toBe('B.png');
    expect(harness.getState().image?.objectUrl).toBe('blob:numora-B');

    defA.resolve({ ok: true, image: makeDecodedImage('A') });
    await pA;

    expect(harness.getState().image?.fileName).toBe('B.png');
    expect(harness.getState().image?.objectUrl).toBe('blob:numora-B');
    expect(staleRevokeSpy).toHaveBeenCalledTimes(1);
    expect(staleRevokeSpy).toHaveBeenCalledWith('blob:numora-A');
    expect(harness.activeRevokes).not.toContain('blob:numora-B');
  });

  it('Scenario B: removing image during decode immediately clears isValidatingUpload, prevents stale commit, and revokes its URL once', async () => {
    const defA = createDeferred<LocalDecodeOutcome>();
    const revokeSpy = vi.fn();

    const coordinator = createUploadCoordinator({
      decodeImage: () => defA.promise,
      revokeObjectUrl: revokeSpy,
    });
    const harness = createHarness();

    const pA = coordinator.processFile(
      new File(['a'], 'A.png', { type: 'image/png' }),
      harness.dispatch,
    );
    expect(harness.getState().ui.isValidatingUpload).toBe(true);

    coordinator.invalidatePending();
    harness.dispatch({ type: 'REMOVE_IMAGE_SOURCE' });

    expect(harness.getState().image).toBeNull();
    expect(harness.getState().ui.isValidatingUpload).toBe(false);
    expect(harness.getState().ui.uploadError).toBeNull();
    expect(harness.getState().ui.projectName).toBe('Untitled Portrait');

    defA.resolve({ ok: true, image: makeDecodedImage('A') });
    await pA;

    expect(harness.getState().image).toBeNull();
    expect(harness.getState().ui.isValidatingUpload).toBe(false);
    expect(harness.dispatched.filter((a) => a.type === 'SET_IMAGE_SOURCE')).toHaveLength(0);
    expect(revokeSpy).toHaveBeenCalledTimes(1);
    expect(revokeSpy).toHaveBeenCalledWith('blob:numora-A');
  });

  it('Scenario B2: normal upload lifecycle transitions isValidatingUpload cleanly from false -> true -> false', async () => {
    const defImg = createDeferred<LocalDecodeOutcome>();
    const revokeSpy = vi.fn();

    const coordinator = createUploadCoordinator({
      decodeImage: () => defImg.promise,
      revokeObjectUrl: revokeSpy,
    });
    const harness = createHarness();

    expect(harness.getState().ui.isValidatingUpload).toBe(false);
    const pending = coordinator.processFile(
      new File(['ok'], 'portrait.png', { type: 'image/png' }),
      harness.dispatch,
    );
    expect(harness.getState().ui.isValidatingUpload).toBe(true);

    defImg.resolve({ ok: true, image: makeDecodedImage('portrait') });
    await pending;

    expect(harness.getState().ui.isValidatingUpload).toBe(false);
    expect(harness.getState().image?.objectUrl).toBe('blob:numora-portrait');
    expect(revokeSpy).not.toHaveBeenCalled();

    harness.unmountProvider();
    expect(harness.activeRevokes).toEqual(['blob:numora-portrait']);
  });

  it('Scenario B3: removing during pending upload A followed by upload B commits only B when A resolves late', async () => {
    const defA = createDeferred<LocalDecodeOutcome>();
    const defB = createDeferred<LocalDecodeOutcome>();
    const revokeSpy = vi.fn();

    const coordinator = createUploadCoordinator({
      decodeImage: (file) => (file.name === 'A.png' ? defA.promise : defB.promise),
      revokeObjectUrl: revokeSpy,
    });
    const harness = createHarness();

    const pA = coordinator.processFile(
      new File(['a'], 'A.png', { type: 'image/png' }),
      harness.dispatch,
    );
    expect(harness.getState().ui.isValidatingUpload).toBe(true);

    coordinator.invalidatePending();
    harness.dispatch({ type: 'REMOVE_IMAGE_SOURCE' });
    expect(harness.getState().image).toBeNull();
    expect(harness.getState().ui.isValidatingUpload).toBe(false);

    const pB = coordinator.processFile(
      new File(['b'], 'B.png', { type: 'image/png' }),
      harness.dispatch,
    );
    expect(harness.getState().ui.isValidatingUpload).toBe(true);

    defB.resolve({ ok: true, image: makeDecodedImage('B') });
    await pB;
    expect(harness.getState().ui.isValidatingUpload).toBe(false);
    expect(harness.getState().image?.fileName).toBe('B.png');
    expect(harness.getState().image?.objectUrl).toBe('blob:numora-B');

    defA.resolve({ ok: true, image: makeDecodedImage('A') });
    await pA;

    expect(harness.getState().ui.isValidatingUpload).toBe(false);
    expect(harness.getState().image?.fileName).toBe('B.png');
    expect(harness.getState().image?.objectUrl).toBe('blob:numora-B');
    expect(revokeSpy).toHaveBeenCalledTimes(1);
    expect(revokeSpy).toHaveBeenCalledWith('blob:numora-A');
    expect(harness.activeRevokes).not.toContain('blob:numora-B');
  });

  it('Scenario C: unmounting during decode suppresses dispatch and revokes URL', async () => {
    const defA = createDeferred<LocalDecodeOutcome>();
    const revokeSpy = vi.fn();
    const dispatchSpy = vi.fn();

    const coordinator = createUploadCoordinator({
      decodeImage: () => defA.promise,
      revokeObjectUrl: revokeSpy,
    });

    const pA = coordinator.processFile(
      new File(['a'], 'A.png', { type: 'image/png' }),
      dispatchSpy,
    );
    const dispatchesBeforeUnmount = dispatchSpy.mock.calls.length;

    coordinator.dispose();
    defA.resolve({ ok: true, image: makeDecodedImage('A') });
    await pA;

    expect(dispatchSpy.mock.calls.length).toBe(dispatchesBeforeUnmount);
    expect(revokeSpy).toHaveBeenCalledWith('blob:numora-A');
  });

  it('Scenario D & G: sequential replacement revokes A only once; StrictMode activate/dispose/activate stays functional', async () => {
    const revokeSpy = vi.fn();
    const coordinator = createUploadCoordinator({
      decodeImage: async (file) => ({
        ok: true,
        image: makeDecodedImage(file.name.replace('.png', '')),
      }),
      revokeObjectUrl: revokeSpy,
    });

    // Simulate React StrictMode mount -> cleanup -> remount before user interaction
    coordinator.activate();
    coordinator.dispose();
    coordinator.activate();
    expect(coordinator.isDisposed()).toBe(false);

    const harness = createHarness();
    await coordinator.processFile(
      new File(['a'], 'A.png', { type: 'image/png' }),
      harness.dispatch,
    );
    expect(harness.getState().image?.objectUrl).toBe('blob:numora-A');

    await coordinator.processFile(
      new File(['b'], 'B.png', { type: 'image/png' }),
      harness.dispatch,
    );
    expect(harness.getState().image?.objectUrl).toBe('blob:numora-B');
    expect(harness.activeRevokes).toEqual(['blob:numora-A']);
    expect(revokeSpy).not.toHaveBeenCalled(); // committed replacement is revoked cleanly once by provider
  });

  it('Scenario E & F: failed validation leaves no active image, and C,A,B rapid uploads leave only C active', async () => {
    const defA = createDeferred<LocalDecodeOutcome>();
    const defB = createDeferred<LocalDecodeOutcome>();
    const defC = createDeferred<LocalDecodeOutcome>();
    const revokeSpy = vi.fn();

    const defFail = createDeferred<LocalDecodeOutcome>();
    const map = new Map([
      ['A.png', defA.promise],
      ['B.png', defB.promise],
      ['C.png', defC.promise],
      ['bad.png', defFail.promise],
    ]);

    const coordinator = createUploadCoordinator({
      decodeImage: (file) =>
        map.get(file.name) ?? Promise.resolve({ ok: false, code: 'DECODE_FAILED', message: 'bad' }),
      revokeObjectUrl: revokeSpy,
    });
    const harness = createHarness();

    const pBad = coordinator.processFile(
      new File(['bad'], 'bad.png', { type: 'image/png' }),
      harness.dispatch,
    );
    expect(harness.getState().ui.isValidatingUpload).toBe(true);
    defFail.resolve({ ok: false, code: 'DECODE_FAILED', message: 'bad' });
    await pBad;
    expect(harness.getState().image).toBeNull();
    expect(harness.getState().ui.isValidatingUpload).toBe(false);
    expect(harness.getState().ui.uploadError).toBe('bad');

    const pA = coordinator.processFile(
      new File(['a'], 'A.png', { type: 'image/png' }),
      harness.dispatch,
    );
    const pB = coordinator.processFile(
      new File(['b'], 'B.png', { type: 'image/png' }),
      harness.dispatch,
    );
    const pC = coordinator.processFile(
      new File(['c'], 'C.png', { type: 'image/png' }),
      harness.dispatch,
    );

    defC.resolve({ ok: true, image: makeDecodedImage('C') });
    await pC;
    defA.resolve({ ok: true, image: makeDecodedImage('A') });
    await pA;
    defB.resolve({ ok: true, image: makeDecodedImage('B') });
    await pB;

    expect(harness.getState().image?.fileName).toBe('C.png');
    expect(revokeSpy).toHaveBeenCalledTimes(2);
    expect(revokeSpy).toHaveBeenCalledWith('blob:numora-A');
    expect(revokeSpy).toHaveBeenCalledWith('blob:numora-B');
  });
});
