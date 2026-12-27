export {
  AdaptiveQualityController,
  MIN_ADAPTIVE_DPR_SCALE,
  type AdaptiveDegradationLevel,
  type AdaptiveQualityOptions,
  type AdaptiveQualityState,
} from './adaptiveQuality';
export {
  FramePerformanceMonitor,
  type FramePerformanceMonitorOptions,
  type FramePerformanceSnapshot,
} from './framePerformanceMonitor';
export {
  detectSoftwareRendererLabel,
  probeHardwareCapabilitiesFromContext,
  recommendQualityTierFromCapabilities,
  type HardwareCapabilityReport,
} from './hardwareProbe';
