import type { CropRect, GenerationConfig, TypographyMetricsPreflight } from './contracts';
import type { FaceDetectionResult } from '../engine/portrait/faceDetection';

export type AnalysisWorkerPhase = 'DECODING' | 'ANALYZING' | 'PLACING' | 'SEQUENCING' | 'PACKING';

export type AnalysisWorkerErrorCode =
  'DECODE_FAILED' | 'OUT_OF_MEMORY' | 'NO_VALID_GRAPHEMES' | 'CANCELLED' | 'UNKNOWN';

export type AnalysisWorkerRequest =
  | {
      type: 'ANALYZE_AND_GENERATE';
      generationId: number;
      imageBitmap: ImageBitmap;
      crop: CropRect;
      config: GenerationConfig;
      preflightMetrics: TypographyMetricsPreflight;
    }
  | {
      type: 'CANCEL';
      generationId: number;
    }
  | {
      type: 'DETECT_FACES';
      requestId: number;
      imageBitmap: ImageBitmap;
      crop: CropRect;
      maxEdgePx?: number | undefined;
      cascadeBytes?: Uint8Array | undefined;
    }
  | {
      type: 'CANCEL_FACE_DETECTION';
      requestId: number;
    };

export type AnalysisWorkerResponse =
  | {
      type: 'PROGRESS';
      generationId: number;
      phase: AnalysisWorkerPhase;
      percent: number;
    }
  | {
      type: 'COMPLETE';
      generationId: number;
      aspectRatio: number;
      widthNorm: number;
      heightNorm: number;
      uniqueGraphemes: string[];
      targetCount: number;
      packedTargetsBuffer: ArrayBuffer;
      analysisTimeMs: number;
    }
  | {
      type: 'ERROR';
      generationId: number;
      code: AnalysisWorkerErrorCode;
      message: string;
    }
  | {
      type: 'FACES_DETECTED';
      requestId: number;
      result: FaceDetectionResult;
    };
