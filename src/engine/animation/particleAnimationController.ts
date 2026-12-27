import {
  CANONICAL_ANIMATION_DURATION_MS,
  clampAnimationTimeMs,
  clampPlaybackSpeed,
  computeFinishingIntensity,
  computeFinishingProgress,
  computeFinishingSweepOffset,
  getAnimationStageAtTime,
} from './animationTimeline';
import { createBrowserAnimationScheduler, type AnimationScheduler } from './animationScheduler';
import type {
  AnimationControllerFramePayload,
  AnimationRendererSink,
  AnimationStyle,
  AnimationTelemetry,
  CanonicalViewportBounds,
  ControllerState,
  ParticleAnimationInitializeOptions,
  ParticleTrajectoryParams,
  UserPlaybackIntent,
} from './animationTypes';
import { DEFAULT_ANIMATION_STYLE } from './animationStyles';
import { generateTrajectoriesForStyle } from './styles/animationStyleRegistry';
import { computeCanonicalViewportBounds } from './particleTrajectory';

export const MAX_ANIMATION_FRAME_DELTA_MS = 50 as const;

export interface ParticleAnimationControllerOptions {
  readonly scheduler?: AnimationScheduler | undefined;
  readonly sink?: AnimationRendererSink | undefined;
  readonly onTelemetry?: ((telemetry: AnimationTelemetry) => void) | undefined;
  readonly onFrame?: ((frame: AnimationControllerFramePayload) => void) | undefined;
  readonly onTrajectoriesUpdated?:
    | ((
        trajectories: readonly ParticleTrajectoryParams[],
        viewportBounds: CanonicalViewportBounds,
      ) => void)
    | undefined;
}

export class ParticleAnimationController {
  private readonly scheduler: AnimationScheduler;
  private readonly sinks = new Set<AnimationRendererSink>();
  private readonly telemetryListeners = new Set<(telemetry: AnimationTelemetry) => void>();
  private readonly frameListeners = new Set<(frame: AnimationControllerFramePayload) => void>();
  /** Complete synchronous animation-callback duration listeners; no extra rAF, no per-frame object. */
  private readonly cpuCallbackListeners = new Set<(cpuCallbackMs: number) => void>();
  private readonly trajectoriesListeners = new Set<
    (
      trajectories: readonly ParticleTrajectoryParams[],
      viewportBounds: CanonicalViewportBounds,
    ) => void
  >();

  private state: ControllerState = 'READY';
  private userPlaybackIntent: UserPlaybackIntent = 'STOP';
  private visibilitySuspended = false;
  private contextLost = false;
  private initialized = false;

  private elapsedMs = 0;
  private speed = 1.0;
  private fps = 0;
  private enableFinishingGlow = true;
  private lastFrameTimestampMs: number | null = null;
  private rafHandle: number | null = null;

  private currentInitOptions: ParticleAnimationInitializeOptions | null = null;
  private animationStyle: AnimationStyle = DEFAULT_ANIMATION_STYLE;
  private viewportBounds: CanonicalViewportBounds | null = null;
  private trajectories: ParticleTrajectoryParams[] = [];

  constructor(options: ParticleAnimationControllerOptions = {}) {
    this.scheduler = options.scheduler ?? createBrowserAnimationScheduler();
    if (options.sink) {
      this.sinks.add(options.sink);
    }
    if (options.onTelemetry) {
      this.telemetryListeners.add(options.onTelemetry);
    }
    if (options.onFrame) {
      this.frameListeners.add(options.onFrame);
    }
    if (options.onTrajectoriesUpdated) {
      this.trajectoriesListeners.add(options.onTrajectoriesUpdated);
    }
  }

  public attachSink(
    sink: AnimationRendererSink,
    options?: { readonly skipInitialRender?: boolean | undefined },
  ): () => void {
    if (this.state === 'DISPOSED') {
      return () => {};
    }
    this.sinks.add(sink);
    if (this.initialized && !options?.skipInitialRender) {
      sink.setAnimationFrame(this.buildFramePayload());
    }
    return () => {
      this.sinks.delete(sink);
    };
  }

  public subscribeTelemetry(listener: (telemetry: AnimationTelemetry) => void): () => void {
    if (this.state === 'DISPOSED') {
      return () => {};
    }
    this.telemetryListeners.add(listener);
    return () => {
      this.telemetryListeners.delete(listener);
    };
  }

  public subscribeFrame(listener: (frame: AnimationControllerFramePayload) => void): () => void {
    if (this.state === 'DISPOSED') {
      return () => {};
    }
    this.frameListeners.add(listener);
    return () => {
      this.frameListeners.delete(listener);
    };
  }

  /** Subscribe to complete synchronous animation-callback duration (not rAF interval; not GPU time). */
  public subscribeCpuCallback(listener: (cpuCallbackMs: number) => void): () => void {
    if (this.state === 'DISPOSED') {
      return () => {};
    }
    this.cpuCallbackListeners.add(listener);
    return () => {
      this.cpuCallbackListeners.delete(listener);
    };
  }

  public subscribeTrajectories(
    listener: (
      trajectories: readonly ParticleTrajectoryParams[],
      viewportBounds: CanonicalViewportBounds,
    ) => void,
  ): () => void {
    if (this.state === 'DISPOSED') {
      return () => {};
    }
    this.trajectoriesListeners.add(listener);
    return () => {
      this.trajectoriesListeners.delete(listener);
    };
  }

  public getAnimationStyle(): AnimationStyle {
    return this.animationStyle;
  }

  public isInitialized(): boolean {
    return this.initialized;
  }

  public getState(): ControllerState {
    return this.state;
  }

  public getTrajectories(): readonly ParticleTrajectoryParams[] {
    return this.trajectories;
  }

  public getViewportBounds(): CanonicalViewportBounds | null {
    return this.viewportBounds;
  }

  public getTelemetry(): AnimationTelemetry {
    const progress = clampAnimationTimeMs(this.elapsedMs) / CANONICAL_ANIMATION_DURATION_MS;
    const sinkStatus = this.resolveSinkPipelineStatus();
    return {
      controllerState: this.state,
      userPlaybackIntent: this.userPlaybackIntent,
      visibilitySuspended: this.visibilitySuspended,
      pipelineStatus: sinkStatus,
      stage: this.initialized ? getAnimationStageAtTime(this.elapsedMs) : 'EMPTY',
      progress,
      elapsedMs: this.elapsedMs,
      totalDurationMs: CANONICAL_ANIMATION_DURATION_MS,
      speed: this.speed,
      fps: this.state === 'PLAYING' ? this.fps : 0,
      particleCount: this.trajectories.length,
      activeTier: this.currentInitOptions?.qualityTier ?? 'MEDIUM',
      crispZoomLimit: this.currentInitOptions?.crispZoomLimit ?? 1,
    };
  }

  private resolveSinkPipelineStatus(): AnimationTelemetry['pipelineStatus'] {
    if (this.contextLost) {
      return 'CONTEXT_LOST';
    }
    for (const sink of this.sinks) {
      if (typeof sink.getPipelineStatus === 'function') {
        return sink.getPipelineStatus();
      }
    }
    return this.initialized ? 'ACTIVE' : 'IDLE';
  }

  public initialize(
    options: ParticleAnimationInitializeOptions,
  ): readonly ParticleTrajectoryParams[] {
    if (this.state === 'DISPOSED') {
      return this.trajectories;
    }

    this.cancelScheduledFrame();
    this.currentInitOptions = options;
    if (options.animationStyle !== undefined) {
      this.animationStyle = options.animationStyle;
    }
    if (options.speed !== undefined) {
      this.speed = clampPlaybackSpeed(options.speed);
    }
    if (options.enableFinishingGlow !== undefined) {
      this.enableFinishingGlow = options.enableFinishingGlow;
    }

    const viewportBounds = computeCanonicalViewportBounds({
      widthNorm: options.composition.widthNorm,
      heightNorm: options.composition.heightNorm,
      cssWidthPx: options.viewport.cssWidthPx,
      cssHeightPx: options.viewport.cssHeightPx,
    });
    const trajectories =
      options.precomputedTrajectories &&
      options.precomputedTrajectories.length === options.composition.targets.length
        ? options.precomputedTrajectories.slice()
        : generateTrajectoriesForStyle(this.animationStyle, {
            composition: options.composition,
            atlas: options.atlas,
            qualityTier: options.qualityTier,
            viewportBounds,
          });

    this.viewportBounds = viewportBounds;
    this.trajectories = trajectories;
    this.initialized = true;
    this.userPlaybackIntent = 'STOP';
    this.lastFrameTimestampMs = null;

    if (options.startAtEnd) {
      this.elapsedMs = CANONICAL_ANIMATION_DURATION_MS;
      this.state = 'COMPLETED';
    } else {
      this.elapsedMs = 0;
      this.state = 'READY';
    }

    this.notifyTrajectoriesUpdated();
    this.emitFrameAndTelemetry();
    return this.trajectories;
  }

  public play(): void {
    if (this.state === 'DISPOSED' || !this.initialized) {
      return;
    }

    this.userPlaybackIntent = 'PLAY';

    if (this.state === 'PLAYING') {
      return;
    }

    if (this.state === 'COMPLETED' || this.elapsedMs >= CANONICAL_ANIMATION_DURATION_MS) {
      this.elapsedMs = 0;
    }

    this.state = 'PLAYING';
    this.emitFrameAndTelemetry();

    if (!this.visibilitySuspended && !this.contextLost) {
      this.lastFrameTimestampMs = this.scheduler.now();
      this.ensureFrameScheduled();
    }
  }

  public pause(): void {
    if (this.state === 'DISPOSED' || !this.initialized) {
      return;
    }

    // Pause is only meaningful from PLAYING/PAUSED. COMPLETED keeps STOP intent.
    if (this.state === 'COMPLETED') {
      this.emitTelemetry();
      return;
    }

    this.userPlaybackIntent = 'PAUSE';
    this.cancelScheduledFrame();
    this.lastFrameTimestampMs = null;

    if (this.state === 'PAUSED') {
      this.emitTelemetry();
      return;
    }

    this.state = 'PAUSED';
    this.emitFrameAndTelemetry();
  }

  public resume(): void {
    if (this.state === 'DISPOSED' || !this.initialized) {
      return;
    }

    if (this.state === 'COMPLETED') {
      return;
    }

    if (this.state === 'PAUSED' || this.state === 'READY') {
      this.play();
    }
  }

  public stop(): void {
    if (this.state === 'DISPOSED' || !this.initialized) {
      return;
    }

    this.userPlaybackIntent = 'STOP';
    this.cancelScheduledFrame();
    this.lastFrameTimestampMs = null;
    this.elapsedMs = 0;
    this.state = 'READY';
    this.emitFrameAndTelemetry();
  }

  public replay(): void {
    if (this.state === 'DISPOSED' || !this.initialized) {
      return;
    }

    this.cancelScheduledFrame();
    this.elapsedMs = 0;
    this.state = 'READY';
    this.play();
  }

  public seek(targetTimeMs: number): void {
    if (this.state === 'DISPOSED' || !this.initialized) {
      return;
    }

    const clamped = clampAnimationTimeMs(targetTimeMs);
    this.elapsedMs = clamped;

    if (clamped >= CANONICAL_ANIMATION_DURATION_MS) {
      this.cancelScheduledFrame();
      this.lastFrameTimestampMs = null;
      this.userPlaybackIntent = 'STOP';
      this.state = 'COMPLETED';
    } else if (this.state === 'COMPLETED') {
      this.state = 'PAUSED';
      this.userPlaybackIntent = 'PAUSE';
    } else if (this.state === 'PLAYING') {
      this.lastFrameTimestampMs = this.scheduler.now();
    }

    this.emitFrameAndTelemetry();
  }

  public setSpeed(speed: number): void {
    if (this.state === 'DISPOSED') {
      return;
    }
    const nextSpeed = clampPlaybackSpeed(speed);
    if (nextSpeed === this.speed) {
      return;
    }
    this.speed = nextSpeed;
    this.emitTelemetry();
  }

  public setFinishingGlowEnabled(enabled: boolean): void {
    if (this.state === 'DISPOSED' || this.enableFinishingGlow === enabled) {
      return;
    }
    this.enableFinishingGlow = enabled;
    if (this.initialized) {
      if (this.elapsedMs > 5750 && this.elapsedMs < CANONICAL_ANIMATION_DURATION_MS) {
        this.emitFrameAndTelemetry();
      } else {
        this.emitTelemetry();
      }
    }
  }

  public resize(viewport: { readonly cssWidthPx: number; readonly cssHeightPx: number }): void {
    if (this.state === 'DISPOSED' || !this.initialized || !this.currentInitOptions) {
      return;
    }

    const nextInit: ParticleAnimationInitializeOptions = {
      ...this.currentInitOptions,
      viewport: {
        cssWidthPx: viewport.cssWidthPx,
        cssHeightPx: viewport.cssHeightPx,
      },
    };
    this.currentInitOptions = nextInit;

    const viewportBounds = computeCanonicalViewportBounds({
      widthNorm: nextInit.composition.widthNorm,
      heightNorm: nextInit.composition.heightNorm,
      cssWidthPx: nextInit.viewport.cssWidthPx,
      cssHeightPx: nextInit.viewport.cssHeightPx,
    });
    const trajectories = generateTrajectoriesForStyle(this.animationStyle, {
      composition: nextInit.composition,
      atlas: nextInit.atlas,
      qualityTier: nextInit.qualityTier,
      viewportBounds,
    });

    this.viewportBounds = viewportBounds;
    this.trajectories = trajectories;
    this.notifyTrajectoriesUpdated();
    this.emitFrameAndTelemetry();
  }

  /**
   * Switches active trajectory style without regenerating the portrait or resetting
   * explicit user-playback intent (`PLAYING` keeps playing without duplicating loops).
   */
  public switchAnimationStyle(
    style: AnimationStyle,
    precomputedTrajectories?: readonly ParticleTrajectoryParams[],
  ): readonly ParticleTrajectoryParams[] {
    if (this.state === 'DISPOSED') {
      return this.trajectories;
    }

    this.animationStyle = style;
    if (this.currentInitOptions) {
      this.currentInitOptions = {
        ...this.currentInitOptions,
        animationStyle: style,
      };
    }

    if (!this.initialized || !this.currentInitOptions || !this.viewportBounds) {
      return this.trajectories;
    }

    const nextTrajectories =
      precomputedTrajectories &&
      precomputedTrajectories.length === this.currentInitOptions.composition.targets.length
        ? precomputedTrajectories.slice()
        : generateTrajectoriesForStyle(style, {
            composition: this.currentInitOptions.composition,
            atlas: this.currentInitOptions.atlas,
            qualityTier: this.currentInitOptions.qualityTier,
            viewportBounds: this.viewportBounds,
          });

    this.trajectories = nextTrajectories;
    this.notifyTrajectoriesUpdated();
    this.emitFrameAndTelemetry();

    if (
      this.state === 'PLAYING' &&
      this.userPlaybackIntent === 'PLAY' &&
      !this.visibilitySuspended &&
      !this.contextLost
    ) {
      this.ensureFrameScheduled();
    }

    return this.trajectories;
  }

  public regenerate(
    options: ParticleAnimationInitializeOptions,
  ): readonly ParticleTrajectoryParams[] {
    return this.initialize(options);
  }

  public setVisibility(isVisible: boolean): void {
    if (this.state === 'DISPOSED') {
      return;
    }
    const nextSuspended = !isVisible;
    if (nextSuspended === this.visibilitySuspended) {
      return;
    }

    this.visibilitySuspended = nextSuspended;

    if (this.visibilitySuspended) {
      this.cancelScheduledFrame();
      this.lastFrameTimestampMs = null;
      this.emitTelemetry();
      return;
    }

    // Resume only when user intent is PLAY and WebGL context is healthy.
    if (
      this.initialized &&
      this.state === 'PLAYING' &&
      this.userPlaybackIntent === 'PLAY' &&
      !this.contextLost
    ) {
      this.lastFrameTimestampMs = this.scheduler.now();
      this.emitTelemetry();
      this.ensureFrameScheduled();
      return;
    }

    this.emitTelemetry();
  }

  public handleContextLost(): void {
    if (this.state === 'DISPOSED' || this.contextLost) {
      return;
    }
    this.contextLost = true;
    this.cancelScheduledFrame();
    this.lastFrameTimestampMs = null;
    this.emitTelemetry();
  }

  public handleContextRestored(): void {
    if (this.state === 'DISPOSED' || !this.contextLost) {
      return;
    }
    this.contextLost = false;
    if (!this.initialized) {
      return;
    }

    this.emitFrameAndTelemetry();

    if (
      this.state === 'PLAYING' &&
      this.userPlaybackIntent === 'PLAY' &&
      !this.visibilitySuspended
    ) {
      this.lastFrameTimestampMs = this.scheduler.now();
      this.ensureFrameScheduled();
    }
  }

  public reset(): void {
    if (this.state === 'DISPOSED') {
      return;
    }

    this.cancelScheduledFrame();
    this.initialized = false;
    this.userPlaybackIntent = 'STOP';
    this.elapsedMs = 0;
    this.fps = 0;
    this.lastFrameTimestampMs = null;
    this.trajectories = [];
    this.viewportBounds = null;
    this.currentInitOptions = null;
    this.state = 'READY';
    this.emitTelemetry();
  }

  public dispose(): void {
    if (this.state === 'DISPOSED') {
      return;
    }

    this.cancelScheduledFrame();
    this.state = 'DISPOSED';
    this.userPlaybackIntent = 'STOP';
    this.initialized = false;
    this.lastFrameTimestampMs = null;
    this.trajectories = [];
    this.viewportBounds = null;
    this.currentInitOptions = null;

    this.emitTelemetry();

    this.sinks.clear();
    this.telemetryListeners.clear();
    this.frameListeners.clear();
    this.cpuCallbackListeners.clear();
    this.trajectoriesListeners.clear();
  }

  private ensureFrameScheduled(): void {
    if (
      this.rafHandle !== null ||
      this.state !== 'PLAYING' ||
      this.visibilitySuspended ||
      this.contextLost
    ) {
      return;
    }
    this.rafHandle = this.scheduler.requestFrame(this.handleAnimationFrame);
  }

  private cancelScheduledFrame(): void {
    if (this.rafHandle !== null) {
      this.scheduler.cancelFrame(this.rafHandle);
      this.rafHandle = null;
    }
  }

  private readonly handleAnimationFrame = (timestampMs: number): void => {
    this.rafHandle = null;
    const callbackStartMs = performance.now();

    if (
      this.state !== 'PLAYING' ||
      !this.initialized ||
      this.visibilitySuspended ||
      this.contextLost
    ) {
      return;
    }

    const previousTs = this.lastFrameTimestampMs ?? timestampMs;
    const rawDt = Math.max(0, timestampMs - previousTs);
    const clampedDt = Math.min(MAX_ANIMATION_FRAME_DELTA_MS, rawDt);
    this.lastFrameTimestampMs = timestampMs;

    if (rawDt > 0.5) {
      const instantFps = Math.min(240, 1000 / Math.max(1, rawDt));
      this.fps =
        this.fps > 0 ? Math.round(this.fps * 0.75 + instantFps * 0.25) : Math.round(instantFps);
    }

    this.elapsedMs = clampAnimationTimeMs(this.elapsedMs + clampedDt * this.speed);

    if (this.elapsedMs >= CANONICAL_ANIMATION_DURATION_MS) {
      this.elapsedMs = CANONICAL_ANIMATION_DURATION_MS;
      this.state = 'COMPLETED';
      this.userPlaybackIntent = 'STOP';
      this.lastFrameTimestampMs = null;
      this.emitFrameAndTelemetry(rawDt > 0 ? rawDt : undefined);
      this.emitCpuCallback(performance.now() - callbackStartMs);
      return;
    }

    this.emitFrameAndTelemetry(rawDt > 0 ? rawDt : undefined);
    this.ensureFrameScheduled();
    this.emitCpuCallback(performance.now() - callbackStartMs);
  };

  private buildFramePayload(frameDeltaMs?: number): AnimationControllerFramePayload {
    const f = computeFinishingProgress(this.elapsedMs);
    const finishingIntensity = this.enableFinishingGlow
      ? computeFinishingIntensity(this.elapsedMs)
      : 0;
    const finishingSweepOffset = computeFinishingSweepOffset(f);
    return {
      elapsedMs: this.elapsedMs,
      finishingIntensity,
      finishingSweepOffset,
      ...(frameDeltaMs !== undefined ? { frameDeltaMs } : {}),
      telemetry: this.getTelemetry(),
    };
  }

  private notifyTrajectoriesUpdated(): void {
    if (!this.viewportBounds) {
      return;
    }
    for (const listener of this.trajectoriesListeners) {
      listener(this.trajectories, this.viewportBounds);
    }
  }

  private emitCpuCallback(cpuCallbackMs: number): void {
    if (!Number.isFinite(cpuCallbackMs) || cpuCallbackMs < 0) {
      return;
    }
    for (const listener of this.cpuCallbackListeners) {
      listener(cpuCallbackMs);
    }
  }

  private emitTelemetry(): void {
    const telemetry = this.getTelemetry();
    for (const listener of this.telemetryListeners) {
      listener(telemetry);
    }
  }

  private emitFrameAndTelemetry(frameDeltaMs?: number): void {
    const frame = this.buildFramePayload(frameDeltaMs);
    for (const sink of this.sinks) {
      sink.setAnimationFrame(frame);
    }
    for (const listener of this.frameListeners) {
      listener(frame);
    }
    for (const listener of this.telemetryListeners) {
      listener(frame.telemetry);
    }
  }
}
