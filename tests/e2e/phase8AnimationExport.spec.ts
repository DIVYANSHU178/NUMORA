import { expect, test } from '@playwright/test';
import { build as viteBuild } from 'vite';
import path from 'node:path';

const SAMPLE_PORTRAIT_PATH = 'tests/fixtures/portrait-sample.png';

async function compileExportBundleIife(): Promise<string> {
  const result = await viteBuild({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: false,
      lib: {
        entry: path.resolve(process.cwd(), 'src/engine/export/index.ts'),
        name: 'NumoraExportP84',
        formats: ['iife'],
        fileName: () => 'export-p84.iife.js',
      },
    },
  });
  const firstOutput = Array.isArray(result) ? result[0] : result;
  if (!firstOutput || !('output' in firstOutput)) {
    throw new Error('Failed to bundle export pipeline for Phase 8.4 E2E test.');
  }
  const chunk = firstOutput.output.find((item) => item.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') {
    throw new Error('Export bundle produced no JS chunk.');
  }
  return chunk.code;
}

test.describe('NUMORA Phase 8.4 Animation Export Engine (GIF, WebM, MP4) E2E', () => {
  test('exports real WebGL2 particle-assembly animations as GIF, WebM, and MP4 in Chromium with verified headers, playback, cancellation, and benchmarks', async ({
    page,
  }) => {
    test.setTimeout(180_000);

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const externalRequests: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('request', (req) => {
      const url = req.url();
      if (
        !url.startsWith('http://127.0.0.1:') &&
        !url.startsWith('http://localhost:') &&
        !url.startsWith('blob:') &&
        !url.startsWith('data:')
      ) {
        externalRequests.push(url);
      }
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await page.locator('input[type="file"]').first().setInputFiles(SAMPLE_PORTRAIT_PATH);
    await expect(page.getByText('Source Preview')).toBeVisible();
    await page.getByLabel('Toolbar quality tier').selectOption('LOW');
    await page.getByRole('button', { name: 'Generate Portrait' }).click();
    await expect(page.getByText('Phase 3 Target Layout Ready')).toBeVisible({ timeout: 25_000 });

    const previewCanvas = page.getByTestId('portrait-webgl-canvas');
    await expect(previewCanvas).toHaveAttribute('data-pipeline-status', 'ACTIVE', {
      timeout: 15_000,
    });

    const previewBefore = await previewCanvas.evaluate((el) => {
      const c = el as HTMLCanvasElement;
      const r = c.getBoundingClientRect();
      return {
        width: c.width,
        height: c.height,
        status: c.getAttribute('data-pipeline-status'),
        rectW: Math.round(r.width),
        rectH: Math.round(r.height),
      };
    });

    const bundleCode = await compileExportBundleIife();
    await page.addScriptTag({ content: bundleCode });

    const auditResults = await page.evaluate(async () => {
      interface GlobalExportP84 {
        NumoraExportP84: {
          createExportCoordinator: (opts?: Record<string, unknown>) => {
            getCapabilities: (refresh?: boolean) => Promise<{
              browserApis: Record<string, boolean>;
              codecs: Record<string, unknown>;
              formats: Record<
                string,
                {
                  apiAvailable: boolean;
                  codecSupported: boolean;
                  exporterImplemented: boolean;
                  usable: boolean;
                  supportedMimeTypes: string[];
                  reason: string;
                }
              >;
            }>;
            startExport: (
              req: Record<string, unknown>,
              input: Record<string, unknown>,
            ) => Promise<{
              jobId: number;
              format: string;
              blob: Blob;
              mimeType: string;
              filename: string;
              widthPx: number;
              heightPx: number;
              byteSize: number;
              durationMs: number;
              animated: boolean;
            }>;
            cancelCurrentExport: () => boolean;
            subscribe: (
              fn: (s: { status: string; progress?: { percent: number } }) => void,
            ) => () => void;
            getSnapshot: () => { status: string };
            dispose: () => void;
          };
          hasValidEbmlWebmHeader: (bytes: Uint8Array) => boolean;
          hasValidMp4ContainerBoxes: (bytes: Uint8Array) => boolean;
        };
      }

      const api = (window as unknown as GlobalExportP84).NumoraExportP84;
      const coordinator = api.createExportCoordinator();
      const caps = await coordinator.getCapabilities(true);

      // Build deterministic multi-target colored glyph portrait spanning center
      const targets = [];
      for (let i = 0; i < 24; i += 1) {
        const col = i % 6;
        const row = Math.floor(i / 6);
        targets.push({
          id: i + 1,
          char: String.fromCharCode(65 + (i % 12)),
          glyphIndex: i % 12,
          targetX: -0.3 + col * 0.12,
          targetY: -0.24 + row * 0.16,
          colorR: 0.25 + (col / 5) * 0.7,
          colorG: 0.55 + (row / 3) * 0.4,
          colorB: 0.9 - (col / 5) * 0.5,
          targetAlpha: 1,
          targetSize: 0.12,
          targetRotation: (col - 2.5) * 0.1,
          priority: i % 4,
        });
      }

      const uniqueGraphemes = Array.from(new Set(targets.map((t) => t.char)));
      const compositionInput = {
        composition: {
          generationId: 804,
          seed: 20261216,
          aspectRatio: 1,
          widthNorm: 1,
          heightNorm: 1,
          uniqueGraphemes,
          targets,
        },
        qualityTier: 'MEDIUM',
        fontFamily: 'Space Grotesk',
        fontWeight: 600,
        uniqueGraphemes,
      };

      const decodeVideoAndSampleFrames = async (
        blob: Blob,
      ): Promise<{
        readonly readyState: number;
        readonly videoWidth: number;
        readonly videoHeight: number;
        readonly duration: number;
        readonly nonZeroStart: number;
        readonly nonZeroMid: number;
        readonly nonZeroEnd: number;
      }> => {
        const url = URL.createObjectURL(blob);
        const video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.preload = 'auto';
        video.src = url;

        const seekAndSample = async (seekSec: number): Promise<number> => {
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(
              () => reject(new Error(`Timed out seeking to ${seekSec}s`)),
              8000,
            );
            const onSeeked = () => {
              clearTimeout(timer);
              video.removeEventListener('seeked', onSeeked);
              resolve();
            };
            video.addEventListener('seeked', onSeeked);
            video.currentTime = seekSec;
          });
          const c = document.createElement('canvas');
          c.width = video.videoWidth;
          c.height = video.videoHeight;
          const ctx = c.getContext('2d')!;
          ctx.drawImage(video, 0, 0);
          const pixels = ctx.getImageData(0, 0, c.width, c.height).data;
          let active = 0;
          for (let i = 0; i < pixels.length; i += 4) {
            if ((pixels[i] ?? 0) > 25 || (pixels[i + 1] ?? 0) > 25 || (pixels[i + 2] ?? 0) > 25) {
              active += 1;
            }
          }
          return active;
        };

        try {
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('Video metadata load timeout')), 8000);
            video.onloadeddata = () => {
              clearTimeout(timer);
              resolve();
            };
            video.onerror = () => {
              clearTimeout(timer);
              reject(new Error(`Video decode error: ${video.error?.message ?? 'unknown'}`));
            };
          });

          const nonZeroStart = await seekAndSample(0.05);
          const nonZeroMid = await seekAndSample(
            Math.min(3.2, Math.max(1.0, video.duration * 0.5)),
          );
          const nonZeroEnd = await seekAndSample(Math.max(0.1, video.duration - 0.08));

          return {
            readyState: video.readyState,
            videoWidth: video.videoWidth,
            videoHeight: video.videoHeight,
            duration: video.duration,
            nonZeroStart,
            nonZeroMid,
            nonZeroEnd,
          };
        } finally {
          video.src = '';
          URL.revokeObjectURL(url);
        }
      };

      // 1. GIF 320x320 @ 15fps (solid background) + determinism check + IMG decode check
      const gif1 = await coordinator.startExport(
        {
          format: 'GIF',
          widthPx: 320,
          heightPx: 320,
          background: { mode: 'solid', hexColor: '#0A0D14' },
          animated: true,
          filename: 'portrait-anim',
          formatOptions: { gif: { fps: 15, maxColors: 128 } },
        },
        compositionInput,
      );
      const gif2 = await coordinator.startExport(
        {
          format: 'GIF',
          widthPx: 320,
          heightPx: 320,
          background: { mode: 'solid', hexColor: '#0A0D14' },
          animated: true,
          filename: 'portrait-anim',
          formatOptions: { gif: { fps: 15, maxColors: 128 } },
        },
        compositionInput,
      );
      const gifBytes1 = new Uint8Array(await gif1.blob.arrayBuffer());
      const gifBytes2 = new Uint8Array(await gif2.blob.arrayBuffer());
      const gifByteIdentical =
        gifBytes1.byteLength === gifBytes2.byteLength &&
        gifBytes1.every((b, idx) => b === gifBytes2[idx]);

      const gifImgUrl = URL.createObjectURL(gif1.blob);
      const gifDims = await new Promise<{ w: number; h: number }>((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
          resolve({ w: img.naturalWidth, h: img.naturalHeight });
          URL.revokeObjectURL(gifImgUrl);
        };
        img.onerror = () => {
          URL.revokeObjectURL(gifImgUrl);
          reject(new Error('Failed to decode exported GIF into Image'));
        };
        img.src = gifImgUrl;
      });

      // Transparent GIF 160x160 @ 10fps
      const gifTrans = await coordinator.startExport(
        {
          format: 'GIF',
          widthPx: 160,
          heightPx: 160,
          background: { mode: 'transparent' },
          animated: true,
          formatOptions: { gif: { fps: 10, maxColors: 64 } },
        },
        compositionInput,
      );

      // 2. WebM 320x320 @ 30fps + playability + 640x640 @ 30fps + 1024x1024 @ 30fps benchmark
      const webm320 = await coordinator.startExport(
        {
          format: 'WEBM',
          widthPx: 320,
          heightPx: 320,
          background: { mode: 'solid', hexColor: '#0A0D14' },
          animated: true,
          filename: 'portrait-video',
          formatOptions: { video: { fps: 30 } },
        },
        compositionInput,
      );
      const webmBytes = new Uint8Array(await webm320.blob.arrayBuffer());
      const webmDecoded = await decodeVideoAndSampleFrames(webm320.blob);

      const webm640 = await coordinator.startExport(
        {
          format: 'WEBM',
          widthPx: 640,
          heightPx: 640,
          background: { mode: 'solid', hexColor: '#0A0D14' },
          animated: true,
          formatOptions: { video: { fps: 30 } },
        },
        compositionInput,
      );

      const webm1024 = await coordinator.startExport(
        {
          format: 'WEBM',
          widthPx: 1024,
          heightPx: 1024,
          background: { mode: 'solid', hexColor: '#0A0D14' },
          animated: true,
          formatOptions: { video: { fps: 30 } },
        },
        compositionInput,
      );

      const gif640 = await coordinator.startExport(
        {
          format: 'GIF',
          widthPx: 640,
          heightPx: 640,
          background: { mode: 'solid', hexColor: '#0A0D14' },
          animated: true,
          formatOptions: { gif: { fps: 15, maxColors: 128 } },
        },
        compositionInput,
      );

      // 3. MP4 320x320 @ 30fps + 640x640 @ 30fps + 1024x1024 @ 30fps when WebCodecs AVC is supported
      let mp4Result: {
        supported: boolean;
        filename?: string;
        mimeType?: string;
        byteSize?: number;
        validBoxes?: boolean;
        decoded?: Awaited<ReturnType<typeof decodeVideoAndSampleFrames>>;
        bench640Ms?: number;
        bench640Bytes?: number;
        bench1024Ms?: number;
        bench1024Bytes?: number;
        errorCode?: string;
      } = { supported: false };

      if (caps.formats.MP4?.usable) {
        const mp4320 = await coordinator.startExport(
          {
            format: 'MP4',
            widthPx: 320,
            heightPx: 320,
            background: { mode: 'solid', hexColor: '#0A0D14' },
            animated: true,
            filename: 'portrait-h264',
            formatOptions: { video: { fps: 30 } },
          },
          compositionInput,
        );
        const mp4Bytes = new Uint8Array(await mp4320.blob.arrayBuffer());
        const mp4Decoded = await decodeVideoAndSampleFrames(mp4320.blob);

        const mp4640 = await coordinator.startExport(
          {
            format: 'MP4',
            widthPx: 640,
            heightPx: 640,
            background: { mode: 'solid', hexColor: '#0A0D14' },
            animated: true,
            formatOptions: { video: { fps: 30 } },
          },
          compositionInput,
        );
        const mp41024 = await coordinator.startExport(
          {
            format: 'MP4',
            widthPx: 1024,
            heightPx: 1024,
            background: { mode: 'solid', hexColor: '#0A0D14' },
            animated: true,
            formatOptions: { video: { fps: 30 } },
          },
          compositionInput,
        );

        mp4Result = {
          supported: true,
          filename: mp4320.filename,
          mimeType: mp4320.mimeType,
          byteSize: mp4320.byteSize,
          validBoxes: api.hasValidMp4ContainerBoxes(mp4Bytes),
          decoded: mp4Decoded,
          bench640Ms: mp4640.durationMs,
          bench640Bytes: mp4640.byteSize,
          bench1024Ms: mp41024.durationMs,
          bench1024Bytes: mp41024.byteSize,
        };
      } else {
        try {
          await coordinator.startExport(
            {
              format: 'MP4',
              widthPx: 320,
              heightPx: 320,
              background: { mode: 'solid', hexColor: '#0A0D14' },
              animated: true,
            },
            compositionInput,
          );
        } catch (err) {
          mp4Result = {
            supported: false,
            errorCode: (err as { code?: string }).code ?? 'UNKNOWN',
          };
        }
      }

      // 4. Mid-export cancellation + immediate clean recovery
      let cancelTriggered = false;
      let cancelErrCode = '';
      const unsubCancel = coordinator.subscribe((snap) => {
        if (!cancelTriggered && snap.status === 'ENCODING' && (snap.progress?.percent ?? 0) >= 52) {
          cancelTriggered = true;
          coordinator.cancelCurrentExport();
        }
      });
      try {
        await coordinator.startExport(
          {
            format: 'WEBM',
            widthPx: 320,
            heightPx: 320,
            background: { mode: 'solid', hexColor: '#0A0D14' },
            animated: true,
            formatOptions: { video: { fps: 30 } },
          },
          compositionInput,
        );
      } catch (err) {
        cancelErrCode = (err as { code?: string }).code ?? 'UNKNOWN';
      }
      unsubCancel();

      const recoveryAfterCancel = await coordinator.startExport(
        {
          format: 'GIF',
          widthPx: 160,
          heightPx: 160,
          background: { mode: 'solid', hexColor: '#0A0D14' },
          animated: true,
          formatOptions: { gif: { fps: 10, maxColors: 64 } },
        },
        compositionInput,
      );

      // 5. P8.4-F01 Check exact 6.500s WebM durations at 15, 24, 30, 60 FPS + F03 MediaRecorder fallback in real Chromium
      const webmFpsDurations: Record<number, number> = {};
      for (const fps of [15, 24, 60] as const) {
        const wRes = await coordinator.startExport(
          {
            format: 'WEBM',
            widthPx: 160,
            heightPx: 160,
            background: { mode: 'solid', hexColor: '#0A0D14' },
            animated: true,
            formatOptions: { video: { fps } },
          },
          compositionInput,
        );
        const wDec = await decodeVideoAndSampleFrames(wRes.blob);
        webmFpsDurations[fps] = wDec.duration;
      }

      const SavedVE = (window as unknown as { VideoEncoder?: unknown }).VideoEncoder;
      const SavedMR = window.MediaRecorder;
      let mediaRecorderFallback: {
        bytes: number;
        mime: string;
        prematureErrorCode: string | null;
        prematureProgressCount: number;
      };
      try {
        (window as unknown as { VideoEncoder?: unknown }).VideoEncoder = undefined;
        // First trigger a real Chromium premature MediaRecorder.stop() on frame 3
        let stopEarly: (() => void) | null = null;
        let mrProgress = 0;
        class InterceptedMediaRecorder extends SavedMR {
          override start(timeslice?: number): void {
            super.start(timeslice);
            stopEarly = () => {
              if (this.state === 'recording') {
                this.stop();
              }
            };
          }
        }
        window.MediaRecorder = InterceptedMediaRecorder as unknown as typeof MediaRecorder;
        const unsubMr = coordinator.subscribe((s) => {
          if (s.status === 'ENCODING' && stopEarly !== null) {
            mrProgress += 1;
            if (mrProgress === 3) {
              stopEarly();
            }
          }
        });
        let prematureErrorCode: string | null = null;
        try {
          await coordinator.startExport(
            {
              format: 'WEBM',
              widthPx: 128,
              heightPx: 128,
              background: { mode: 'solid', hexColor: '#0A0D14' },
              animated: true,
              formatOptions: { video: { fps: 15 } },
            },
            compositionInput,
          );
        } catch (err) {
          prematureErrorCode = (err as { code?: string }).code ?? String(err);
        } finally {
          unsubMr();
          window.MediaRecorder = SavedMR;
        }

        // Follow-up real Chromium MediaRecorder fallback export succeeds cleanly
        const mrRes = await coordinator.startExport(
          {
            format: 'WEBM',
            widthPx: 128,
            heightPx: 128,
            background: { mode: 'solid', hexColor: '#0A0D14' },
            animated: true,
            formatOptions: { video: { fps: 15 } },
          },
          compositionInput,
        );
        mediaRecorderFallback = {
          bytes: mrRes.byteSize,
          mime: mrRes.mimeType,
          prematureErrorCode,
          prematureProgressCount: mrProgress,
        };
      } finally {
        window.MediaRecorder = SavedMR;
        (window as unknown as { VideoEncoder?: unknown }).VideoEncoder = SavedVE;
      }

      coordinator.dispose();

      return {
        capabilities: caps,
        gif: {
          filename: gif1.filename,
          mimeType: gif1.mimeType,
          byteSize: gif1.byteSize,
          durationMs: gif1.durationMs,
          header: String.fromCharCode(...gifBytes1.slice(0, 6)),
          trailer: gifBytes1[gifBytes1.byteLength - 1],
          byteIdentical: gifByteIdentical,
          decodedDims: gifDims,
          transByteSize: gifTrans.byteSize,
          bench640Ms: gif640.durationMs,
          bench640Bytes: gif640.byteSize,
        },
        webm: {
          filename: webm320.filename,
          mimeType: webm320.mimeType,
          byteSize: webm320.byteSize,
          durationMs: webm320.durationMs,
          validEbml: api.hasValidEbmlWebmHeader(webmBytes),
          decoded: webmDecoded,
          fpsDurations: webmFpsDurations,
          mediaRecorderFallback,
          bench640Ms: webm640.durationMs,
          bench640Bytes: webm640.byteSize,
          bench1024Ms: webm1024.durationMs,
          bench1024Bytes: webm1024.byteSize,
        },
        mp4: mp4Result,
        cancellation: {
          cancelTriggered,
          cancelErrCode,
          recoveryByteSize: recoveryAfterCancel.byteSize,
        },
      };
    });

    // Attach structured JSON summary into test output log for benchmark evidence
    test.info().annotations.push({
      type: 'phase84-benchmarks',
      description: JSON.stringify({
        gif: auditResults.gif,
        webm: auditResults.webm,
        mp4: auditResults.mp4,
      }),
    });
    console.log(
      'PHASE_8_4_BENCHMARKS:',
      JSON.stringify(
        {
          gif: auditResults.gif,
          webm: auditResults.webm,
          mp4: auditResults.mp4,
          cancellation: auditResults.cancellation,
        },
        null,
        2,
      ),
    );

    // Capabilities verification
    for (const fmt of ['PNG', 'JPEG', 'SVG', 'WEBM', 'MP4', 'GIF'] as const) {
      expect(auditResults.capabilities.formats[fmt]?.exporterImplemented).toBe(true);
    }
    expect(auditResults.capabilities.formats.GIF?.usable).toBe(true);
    expect(auditResults.capabilities.formats.WEBM?.usable).toBe(true);

    // GIF verification
    expect(auditResults.gif.filename).toBe('portrait-anim.gif');
    expect(auditResults.gif.mimeType).toBe('image/gif');
    expect(auditResults.gif.header).toBe('GIF89a');
    expect(auditResults.gif.trailer).toBe(0x3b);
    expect(auditResults.gif.byteIdentical).toBe(true);
    expect(auditResults.gif.decodedDims).toEqual({ w: 320, h: 320 });
    expect(auditResults.gif.transByteSize).toBeGreaterThan(200);

    // WebM verification (real EBML + decoded HTMLVideoElement exact 6.500s across 15, 24, 30, 60 FPS)
    expect(auditResults.webm.filename).toBe('portrait-video.webm');
    expect(auditResults.webm.mimeType.startsWith('video/webm')).toBe(true);
    expect(auditResults.webm.validEbml).toBe(true);
    expect(auditResults.webm.decoded.videoWidth).toBe(320);
    expect(auditResults.webm.decoded.videoHeight).toBe(320);
    expect(Math.abs(auditResults.webm.decoded.duration - 6.5)).toBeLessThan(0.02);
    for (const fps of [15, 24, 60] as const) {
      expect(Math.abs((auditResults.webm.fpsDurations[fps] ?? 0) - 6.5)).toBeLessThan(0.02);
    }
    expect(auditResults.webm.mediaRecorderFallback.prematureErrorCode).toBe('ENCODING_FAILED');
    expect(auditResults.webm.mediaRecorderFallback.prematureProgressCount).toBeLessThan(10);
    expect(auditResults.webm.mediaRecorderFallback.bytes).toBeGreaterThan(1000);
    expect(auditResults.webm.mediaRecorderFallback.mime.startsWith('video/webm')).toBe(true);
    expect(auditResults.webm.decoded.nonZeroEnd).toBeGreaterThan(
      auditResults.webm.decoded.nonZeroStart,
    );

    // MP4 verification (honest WebCodecs AVC validation when supported)
    if (auditResults.mp4.supported) {
      expect(auditResults.mp4.filename).toBe('portrait-h264.mp4');
      expect(auditResults.mp4.mimeType?.startsWith('video/mp4')).toBe(true);
      expect(auditResults.mp4.validBoxes).toBe(true);
      expect(auditResults.mp4.decoded?.videoWidth).toBe(320);
      expect(auditResults.mp4.decoded?.videoHeight).toBe(320);
      expect(Math.abs((auditResults.mp4.decoded?.duration ?? 0) - 6.5)).toBeLessThan(0.25);
      expect(auditResults.mp4.decoded?.nonZeroEnd).toBeGreaterThan(
        auditResults.mp4.decoded?.nonZeroStart ?? -1,
      );
    } else {
      expect(auditResults.mp4.errorCode).toBe('UNSUPPORTED_FORMAT');
    }

    // Cancellation & recovery
    expect(auditResults.cancellation.cancelTriggered).toBe(true);
    expect(auditResults.cancellation.cancelErrCode).toBe('CANCELLED');
    expect(auditResults.cancellation.recoveryByteSize).toBeGreaterThan(100);

    // Preview canvas unchanged + zero errors / zero external requests
    const previewAfter = await previewCanvas.evaluate((el) => {
      const c = el as HTMLCanvasElement;
      const r = c.getBoundingClientRect();
      return {
        width: c.width,
        height: c.height,
        status: c.getAttribute('data-pipeline-status'),
        rectW: Math.round(r.width),
        rectH: Math.round(r.height),
      };
    });
    expect(previewAfter).toEqual(previewBefore);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(externalRequests).toEqual([]);
  });
});
