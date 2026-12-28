import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../../src/app/App';
import { ImagePreview } from '../../src/components/canvas/ImagePreview';
import { ImageSourcePanel } from '../../src/components/upload/ImageSourcePanel';
import { StudioContext } from '../../src/hooks/useStudioContext';
import { CURATED_DEMO_PORTRAITS } from '../../src/state/samplePortraits';
import { createInitialStudioState } from '../../src/state/studioConfig';
import { studioReducer, type StudioAction } from '../../src/state/studioReducer';
import {
  createUploadCoordinator,
  type LocalDecodeOutcome,
} from '../../src/state/uploadCoordinator';
import {
  detectImageFormatFromBytes,
  validateImageCandidate,
  type DecodedLocalImageMeta,
} from '../../src/utils/imageValidation';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSampleDecodedImage(fileName: string, id: string): DecodedLocalImageMeta {
  return {
    fileName,
    mimeType: 'image/webp',
    format: 'WEBP',
    fileSizeBytes: 76010,
    naturalWidth: 768,
    naturalHeight: 1024,
    objectUrl: `blob:numora-sample-${id}`,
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
  };
}

describe('Phase 11.3 curated demo portraits & sample picker', () => {
  it('bundles 4 valid local WebP synthetic portraits under public/samples/ with zero remote URLs', () => {
    expect(CURATED_DEMO_PORTRAITS).toHaveLength(4);
    const samplesDir = path.resolve(process.cwd(), 'public', 'samples');

    for (const sample of CURATED_DEMO_PORTRAITS) {
      expect(sample.assetUrl.startsWith('/samples/')).toBe(true);
      expect(sample.assetUrl).not.toMatch(/^https?:\/\//i);
      expect(sample.fileName.endsWith('.webp')).toBe(true);

      const filePath = path.join(samplesDir, sample.fileName);
      expect(fs.existsSync(filePath)).toBe(true);
      const bytes = new Uint8Array(fs.readFileSync(filePath));
      expect(bytes.byteLength).toBeGreaterThan(10_000);
      expect(detectImageFormatFromBytes(bytes)).toBe('WEBP');
      const headerResult = validateImageCandidate({
        name: sample.fileName,
        type: sample.mimeType,
        size: bytes.byteLength,
        headerBytes: bytes.subarray(0, 16),
      });
      expect(headerResult).toEqual({ ok: true, format: 'WEBP' });
    }
  });

  it('renders sample picker in initial Studio SSR markup and tracks active selection cleanly by sampleId', () => {
    const initialHtml = renderToStaticMarkup(createElement(App));
    expect(initialHtml).toContain('Curated demo portraits');
    for (const sample of CURATED_DEMO_PORTRAITS) {
      expect(initialHtml).toContain(sample.label);
      expect(initialHtml).toContain(sample.assetUrl);
    }

    const sampleA = CURATED_DEMO_PORTRAITS[0]!;
    const selectedState = studioReducer(createInitialStudioState(), {
      type: 'SET_IMAGE_SOURCE',
      image: makeSampleDecodedImage(sampleA.fileName, sampleA.id),
      sampleId: sampleA.id,
    });
    expect(selectedState.image?.sampleId).toBe(sampleA.id);

    const selectedHtml = renderToStaticMarkup(
      createElement(
        StudioContext.Provider,
        { value: { state: selectedState, dispatch: () => {} } },
        createElement(ImageSourcePanel),
      ),
    );
    expect(selectedHtml).toContain('aria-pressed="true"');
    expect(selectedHtml).toContain('Active');

    // Custom upload with matching filename must NOT mark sample card active
    const customState = studioReducer(selectedState, {
      type: 'SET_IMAGE_SOURCE',
      image: makeSampleDecodedImage(sampleA.fileName, 'custom'),
    });
    expect(customState.image?.sampleId).toBeUndefined();
  });

  it('handles rapid sample switches, custom-vs-sample races, errors, corrupted samples, and unmount safely', async () => {
    const [sample1, sample2] = CURATED_DEMO_PORTRAITS;
    expect(sample1).toBeDefined();
    expect(sample2).toBeDefined();

    // 1. Rapid sample1 -> sample2: aborts sample1 fetch and commits only sample2
    const fetchSignals: AbortSignal[] = [];
    const fetch1 = createDeferred<File>();
    const fetch2 = createDeferred<File>();
    const decode1 = createDeferred<LocalDecodeOutcome>();
    const decode2 = createDeferred<LocalDecodeOutcome>();
    const revokeSpy = vi.fn();

    const coordinator = createUploadCoordinator({
      fetchSampleFile: (sample, signal) => {
        fetchSignals.push(signal);
        return sample.id === sample1!.id ? fetch1.promise : fetch2.promise;
      },
      decodeImage: (file) => (file.name === sample1!.fileName ? decode1.promise : decode2.promise),
      revokeObjectUrl: revokeSpy,
    });
    const harness = createHarness();

    const p1 = coordinator.processSample(sample1!, harness.dispatch);
    const p2 = coordinator.processSample(sample2!, harness.dispatch);

    expect(fetchSignals[0]?.aborted).toBe(true);
    expect(fetchSignals[1]?.aborted).toBe(false);

    fetch2.resolve(new File(['webp2'], sample2!.fileName, { type: 'image/webp' }));
    decode2.resolve({
      ok: true,
      image: makeSampleDecodedImage(sample2!.fileName, sample2!.id),
    });
    await p2;

    // Even if fetch1 resolved ignoring signal, stale guard revokes any late decode and preserves sample2
    fetch1.resolve(new File(['webp1'], sample1!.fileName, { type: 'image/webp' }));
    decode1.resolve({
      ok: true,
      image: makeSampleDecodedImage(sample1!.fileName, sample1!.id),
    });
    await p1;

    expect(harness.getState().image?.sampleId).toBe(sample2!.id);
    expect(harness.getState().image?.fileName).toBe(sample2!.fileName);

    // 2. Custom upload supersedes pending sample fetch and clears sampleId
    const fetch3 = createDeferred<File>();
    const decodeCustom = createDeferred<LocalDecodeOutcome>();
    const customCoord = createUploadCoordinator({
      fetchSampleFile: (_sample, signal) => {
        fetchSignals.push(signal);
        return fetch3.promise;
      },
      decodeImage: () => decodeCustom.promise,
      revokeObjectUrl: revokeSpy,
    });
    const pSample = customCoord.processSample(sample1!, harness.dispatch);
    const pCustom = customCoord.processFile(
      new File(['custom'], 'custom.png', { type: 'image/png' }),
      harness.dispatch,
    );
    expect(fetchSignals[2]?.aborted).toBe(true);

    decodeCustom.resolve({
      ok: true,
      image: {
        fileName: 'custom.png',
        mimeType: 'image/png',
        format: 'PNG',
        fileSizeBytes: 1024,
        naturalWidth: 400,
        naturalHeight: 400,
        objectUrl: 'blob:numora-custom-upload',
      },
    });
    await pCustom;
    fetch3.reject(new DOMException('Aborted', 'AbortError'));
    await pSample;

    expect(harness.getState().image?.fileName).toBe('custom.png');
    expect(harness.getState().image?.sampleId).toBeUndefined();
    expect(harness.activeRevokes).toContain(`blob:numora-sample-${sample2!.id}`);

    // 3. Fetch failure surfaces upload error cleanly without active image
    const failCoord = createUploadCoordinator({
      fetchSampleFile: async () => {
        throw new Error('HTTP 404');
      },
    });
    const failHarness = createHarness();
    await failCoord.processSample(sample1!, failHarness.dispatch);
    expect(failHarness.getState().image).toBeNull();
    expect(failHarness.getState().ui.isValidatingUpload).toBe(false);
    expect(failHarness.getState().ui.uploadError).toContain(sample1!.label);

    // 4. Corrupted sample asset rejected by validation pipeline
    const corruptCoord = createUploadCoordinator({
      fetchSampleFile: async () =>
        new File(['not-a-webp'], sample1!.fileName, { type: 'image/webp' }),
      decodeImage: async () => ({
        ok: false,
        code: 'INVALID_MAGIC_BYTES',
        message: 'Corrupted WebP header.',
      }),
    });
    await corruptCoord.processSample(sample1!, failHarness.dispatch);
    expect(failHarness.getState().image).toBeNull();
    expect(failHarness.getState().ui.uploadError).toBe('Corrupted WebP header.');

    // 5. Unmount (dispose) during pending sample fetch/decode suppresses commit and revokes URL
    const unmountFetch = createDeferred<File>();
    const unmountDecode = createDeferred<LocalDecodeOutcome>();
    const unmountRevoke = vi.fn();
    const unmountDispatch = vi.fn();
    const unmountCoord = createUploadCoordinator({
      fetchSampleFile: () => unmountFetch.promise,
      decodeImage: () => unmountDecode.promise,
      revokeObjectUrl: unmountRevoke,
    });
    const pUnmount = unmountCoord.processSample(sample1!, unmountDispatch);
    unmountFetch.resolve(new File(['webp'], sample1!.fileName, { type: 'image/webp' }));
    await Promise.resolve();
    unmountCoord.dispose();
    unmountDecode.resolve({
      ok: true,
      image: makeSampleDecodedImage(sample1!.fileName, 'unmount'),
    });
    await pUnmount;
    expect(unmountRevoke).toHaveBeenCalledWith('blob:numora-sample-unmount');
  });

  it('M7A-01: treats same-sample re-selection as a no-op, supports retry after failure, handles A -> B -> A races, and clears pending state on cancel/file/dispose', async () => {
    const [sampleA, sampleB] = CURATED_DEMO_PORTRAITS;
    expect(sampleA).toBeDefined();
    expect(sampleB).toBeDefined();

    // 1. Committed same-sample re-selection triggers zero fetch, zero decode, and zero dispatch
    const fetchSpy = vi.fn(
      async (sample: (typeof CURATED_DEMO_PORTRAITS)[number]) =>
        new File(['webp'], sample.fileName, { type: 'image/webp' }),
    );
    const decodeSpy = vi.fn(async (_file: File): Promise<LocalDecodeOutcome> => ({
      ok: true,
      image: makeSampleDecodedImage(sampleA!.fileName, sampleA!.id),
    }));
    const coord = createUploadCoordinator({ fetchSampleFile: fetchSpy, decodeImage: decodeSpy });
    const harness = createHarness();

    await coord.processSample(sampleA!, harness.dispatch, { currentSampleId: null });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(decodeSpy).toHaveBeenCalledTimes(1);
    expect(coord.getPendingSampleId()).toBeNull();
    expect(coord.hasPendingRequest()).toBe(false);

    const dispatchedBefore = harness.dispatched.length;
    await coord.processSample(sampleA!, harness.dispatch, { currentSampleId: sampleA!.id });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(decodeSpy).toHaveBeenCalledTimes(1);
    expect(harness.dispatched).toHaveLength(dispatchedBefore);

    // 2. Duplicate in-flight click on the same sample does not abort or duplicate fetch
    const inFlightFetch = createDeferred<File>();
    const inFlightDecode = createDeferred<LocalDecodeOutcome>();
    const inFlightSignals: AbortSignal[] = [];
    const inFlightSpy = vi.fn(
      (_s: (typeof CURATED_DEMO_PORTRAITS)[number], signal: AbortSignal) => {
        inFlightSignals.push(signal);
        return inFlightFetch.promise;
      },
    );
    const inFlightCoord = createUploadCoordinator({
      fetchSampleFile: inFlightSpy,
      decodeImage: () => inFlightDecode.promise,
    });
    const inFlightHarness = createHarness();
    const firstP = inFlightCoord.processSample(sampleA!, inFlightHarness.dispatch, {
      currentSampleId: null,
    });
    expect(inFlightCoord.getPendingSampleId()).toBe(sampleA!.id);
    expect(inFlightCoord.hasPendingRequest()).toBe(true);
    const secondP = inFlightCoord.processSample(sampleA!, inFlightHarness.dispatch, {
      currentSampleId: null,
    });
    expect(inFlightSpy).toHaveBeenCalledTimes(1);
    expect(inFlightSignals[0]?.aborted).toBe(false);

    inFlightFetch.resolve(new File(['webpA'], sampleA!.fileName, { type: 'image/webp' }));
    inFlightDecode.resolve({
      ok: true,
      image: makeSampleDecodedImage(sampleA!.fileName, sampleA!.id),
    });
    await Promise.all([firstP, secondP]);
    expect(inFlightCoord.getPendingSampleId()).toBeNull();
    expect(inFlightCoord.hasPendingRequest()).toBe(false);

    // 3. Failed fetch clears pendingSampleId so immediate retry succeeds
    let shouldFail = true;
    const retrySpy = vi.fn(async (sample: (typeof CURATED_DEMO_PORTRAITS)[number]) => {
      if (shouldFail) {
        throw new Error('HTTP 500');
      }
      return new File(['ok'], sample.fileName, { type: 'image/webp' });
    });
    const retryCoord = createUploadCoordinator({
      fetchSampleFile: retrySpy,
      decodeImage: async () => ({
        ok: true,
        image: makeSampleDecodedImage(sampleA!.fileName, sampleA!.id),
      }),
    });
    const retryHarness = createHarness();
    await retryCoord.processSample(sampleA!, retryHarness.dispatch);
    expect(retryCoord.getPendingSampleId()).toBeNull();
    expect(retryCoord.hasPendingRequest()).toBe(false);
    expect(retryHarness.getState().image).toBeNull();
    shouldFail = false;
    await retryCoord.processSample(sampleA!, retryHarness.dispatch);
    expect(retrySpy).toHaveBeenCalledTimes(2);
    expect(retryHarness.getState().image?.sampleId).toBe(sampleA!.id);

    // 4. Rapid A (committed) -> B (in flight) -> A cancels B and settles cleanly on A
    const fB = createDeferred<File>();
    const fA = createDeferred<File>();
    const raceSignals: { id: string; signal: AbortSignal }[] = [];
    const raceCoord = createUploadCoordinator({
      fetchSampleFile: (sample, signal) => {
        raceSignals.push({ id: sample.id, signal });
        return sample.id === sampleB!.id ? fB.promise : fA.promise;
      },
      decodeImage: async (file) => ({
        ok: true,
        image: makeSampleDecodedImage(
          file.name,
          file.name === sampleA!.fileName ? sampleA!.id : sampleB!.id,
        ),
      }),
    });
    const raceHarness = createHarness();
    raceHarness.dispatch({
      type: 'SET_IMAGE_SOURCE',
      image: makeSampleDecodedImage(sampleA!.fileName, sampleA!.id),
      sampleId: sampleA!.id,
    });
    const pB = raceCoord.processSample(sampleB!, raceHarness.dispatch, {
      currentSampleId: sampleA!.id,
    });
    const pA = raceCoord.processSample(sampleA!, raceHarness.dispatch, {
      currentSampleId: sampleA!.id,
    });
    expect(raceSignals[0]?.id).toBe(sampleB!.id);
    expect(raceSignals[0]?.signal.aborted).toBe(true);
    expect(raceSignals[1]?.id).toBe(sampleA!.id);
    fA.resolve(new File(['a'], sampleA!.fileName, { type: 'image/webp' }));
    fB.reject(new DOMException('Aborted', 'AbortError'));
    await Promise.all([pB, pA]);
    expect(raceHarness.getState().image?.sampleId).toBe(sampleA!.id);
    expect(raceCoord.getPendingSampleId()).toBeNull();

    // 5. invalidatePending, processFile, and dispose clear pendingSampleId / pendingRequest
    const cancelFetch = createDeferred<File>();
    const cancelCoord = createUploadCoordinator({
      fetchSampleFile: () => cancelFetch.promise,
      decodeImage: async () => ({
        ok: true,
        image: makeSampleDecodedImage('custom.png', 'custom'),
      }),
    });
    const cancelHarness = createHarness();
    const pCancel = cancelCoord.processSample(sampleA!, cancelHarness.dispatch);
    expect(cancelCoord.getPendingSampleId()).toBe(sampleA!.id);
    cancelCoord.invalidatePending();
    expect(cancelCoord.getPendingSampleId()).toBeNull();
    expect(cancelCoord.hasPendingRequest()).toBe(false);
    cancelFetch.reject(new DOMException('Aborted', 'AbortError'));
    await pCancel;

    const pFile = cancelCoord.processFile(
      new File(['c'], 'custom.png', { type: 'image/png' }),
      cancelHarness.dispatch,
    );
    await pFile;
    expect(cancelCoord.hasPendingRequest()).toBe(false);
    expect(cancelCoord.getPendingSampleId()).toBeNull();

    const dispFetch = createDeferred<File>();
    const dispCoord = createUploadCoordinator({ fetchSampleFile: () => dispFetch.promise });
    const pDisp = dispCoord.processSample(sampleB!, cancelHarness.dispatch);
    expect(dispCoord.getPendingSampleId()).toBe(sampleB!.id);
    dispCoord.dispose();
    expect(dispCoord.getPendingSampleId()).toBeNull();
    expect(dispCoord.hasPendingRequest()).toBe(false);
    dispFetch.reject(new DOMException('Aborted', 'AbortError'));
    await pDisp;
  });

  it('M7A-02: renders Source Preview guidance CTA without auto-generation and keeps status outside button', () => {
    const sampleA = CURATED_DEMO_PORTRAITS[0]!;
    const readyState = studioReducer(createInitialStudioState(), {
      type: 'SET_IMAGE_SOURCE',
      image: makeSampleDecodedImage(sampleA.fileName, sampleA.id),
      sampleId: sampleA.id,
    });
    expect(readyState.generation.status).toBe('IDLE');
    expect(readyState.generation.composition).toBeNull();

    const html = renderToStaticMarkup(
      createElement(
        StudioContext.Provider,
        { value: { state: readyState, dispatch: () => {} } },
        createElement(ImagePreview),
      ),
    );
    expect(html).toContain('data-testid="source-preview-ready-bar"');
    expect(html).toContain('data-testid="source-preview-generate-cta"');
    expect(html).toContain('Source image ready');
    expect(html).toContain('Start Generation');
    expect(html).toContain('aria-label="Start portrait generation from Source Preview"');
    expect(html).toContain('role="status"');
  });
});
