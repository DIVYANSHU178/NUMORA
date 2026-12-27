import type { PortraitComposition } from '../../src/types/contracts';
import type {
  ExportCapabilitiesSnapshot,
  ExportCompositionInput,
  ExportErrorCode,
  ExportFormat,
  ExportJobSnapshot,
  ExportProgress,
  ExportRequest,
  ExportResult,
  ExportStatus,
} from '../../src/engine/export';
import {
  ALL_EXPORT_FORMATS,
  createExportCoordinator,
  validateExportRequest,
} from '../../src/engine/export';

export const P81_VALID_FORMATS: readonly ExportFormat[] = ALL_EXPORT_FORMATS;

export const P81_VALID_REQUEST: ExportRequest = {
  format: 'PNG',
  widthPx: 1920,
  heightPx: 1080,
  background: { mode: 'transparent' },
  animated: false,
  quality: 0.92,
  elapsedMs: 6500,
  filename: 'portrait-test',
};

export const P81_SOLID_VIDEO_REQUEST: ExportRequest = {
  format: 'WEBM',
  widthPx: 1280,
  heightPx: 720,
  background: { mode: 'solid', hexColor: '#07080B' },
  animated: true,
  formatOptions: {
    video: { fps: 30, bitrateBps: 4_000_000 },
  },
};

// @ts-expect-error ExportFormat rejects arbitrary format strings
export const P81_INVALID_FORMAT: ExportFormat = 'TIFF';

// @ts-expect-error ExportRequest rejects undefined background config
export const P81_MISSING_BACKGROUND: ExportRequest = {
  format: 'PNG',
  widthPx: 640,
  heightPx: 640,
  animated: false,
};

// @ts-expect-error Solid background requires hexColor
export const P81_SOLID_MISSING_HEX: ExportRequest['background'] = {
  mode: 'solid',
};

export function assertStatusExhaustive(status: ExportStatus): string {
  switch (status) {
    case 'IDLE':
    case 'VALIDATING':
    case 'PREPARING':
    case 'RENDERING':
    case 'ENCODING':
    case 'COMPLETED':
    case 'CANCELLED':
    case 'ERROR':
      return status;
  }
}

export function assertJobSnapshotNarrowing(snapshot: ExportJobSnapshot): ExportProgress | null {
  if (snapshot.status === 'COMPLETED') {
    const result: ExportResult = snapshot.result;
    return result.byteSize >= 0 ? snapshot.progress : null;
  }
  if (snapshot.status === 'ERROR') {
    const code: ExportErrorCode = snapshot.error.code;
    return code === 'UNKNOWN' ? snapshot.progress : snapshot.progress;
  }
  return snapshot.progress;
}

export function assertCapabilitiesShape(snapshot: ExportCapabilitiesSnapshot): boolean {
  return snapshot.formats.PNG.usable && snapshot.codecs.webCodecsVp9;
}

export function assertCoordinatorTyped(composition: PortraitComposition): Promise<ExportResult> {
  const validated = validateExportRequest(P81_VALID_REQUEST);
  const coordinator = createExportCoordinator();
  const input: ExportCompositionInput = {
    composition,
    qualityTier: 'HIGH',
    fontFamily: 'Inter',
    fontWeight: 600,
    uniqueGraphemes: ['A'],
  };
  return coordinator.startExport(validated.request, input);
}
