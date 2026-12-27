import { Component, type ErrorInfo, type ReactNode } from 'react';

export interface ErrorBoundaryProps {
  readonly children: ReactNode;
  readonly fallbackTitle?: string | undefined;
  readonly fallbackMessage?: string | undefined;
  readonly compact?: boolean | undefined;
  readonly onReset?: (() => void) | undefined;
}

interface ErrorBoundaryState {
  readonly hasError: boolean;
  readonly errorMessage: string | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public override state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: null,
  };

  public static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error.message || 'An unexpected rendering error occurred.',
    };
  }

  public override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Error details are surfaced cleanly via local UI state without external reporting.
  }

  private readonly handleReset = (): void => {
    this.setState({ hasError: false, errorMessage: null });
    this.props.onReset?.();
  };

  private readonly handleReload = (): void => {
    if (typeof window !== 'undefined' && typeof window.location?.reload === 'function') {
      window.location.reload();
    }
  };

  public override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const title = this.props.fallbackTitle ?? 'Something went wrong';
    const message =
      this.props.fallbackMessage ??
      'NUMORA encountered an unexpected local error. Your images were never uploaded.';

    if (this.props.compact) {
      return (
        <div
          role="alert"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
        >
          <div className="w-full max-w-md space-y-3 rounded-xl border border-[#F06A72]/40 bg-[#12151C] p-5 text-[#F1F2F4] shadow-2xl">
            <h2 className="text-sm font-semibold">{title}</h2>
            <p className="text-xs leading-relaxed text-[#A0A5B0]">{message}</p>
            {this.state.errorMessage ? (
              <p className="rounded border border-[#242832] bg-[#0B0D12] px-2.5 py-1.5 font-mono text-[11px] text-[#F7A3A8]">
                {this.state.errorMessage}
              </p>
            ) : null}
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={this.handleReset}
                className="rounded-md border border-[#323846] bg-[#171B24] px-3 py-1.5 text-xs font-medium text-[#F1F2F4] hover:border-[#7C6AF6] focus-visible:outline-2 focus-visible:outline-[#7C6AF6]"
              >
                Close & Recover
              </button>
            </div>
          </div>
        </div>
      );
    }

    return (
      <main
        role="alert"
        className="flex min-h-dvh flex-col items-center justify-center bg-[#07080B] px-6 text-center text-[#F1F2F4]"
      >
        <div className="w-full max-w-md space-y-4 rounded-xl border border-[#242832] bg-[#12151C] p-6">
          <h1 className="text-base font-semibold">{title}</h1>
          <p className="text-xs leading-relaxed text-[#A0A5B0]">{message}</p>
          {this.state.errorMessage ? (
            <p className="rounded border border-[#242832] bg-[#0B0D12] px-3 py-2 font-mono text-[11px] text-[#F7A3A8]">
              {this.state.errorMessage}
            </p>
          ) : null}
          <div className="flex items-center justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={this.handleReset}
              className="rounded-md border border-[#323846] bg-[#171B24] px-3.5 py-1.5 text-xs font-medium text-[#F1F2F4] hover:border-[#7C6AF6] focus-visible:outline-2 focus-visible:outline-[#7C6AF6]"
            >
              Try Again
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              className="rounded-md bg-[#5B49E6] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#6857EE] focus-visible:outline-2 focus-visible:outline-[#7C6AF6]"
            >
              Reload Studio
            </button>
          </div>
        </div>
      </main>
    );
  }
}
