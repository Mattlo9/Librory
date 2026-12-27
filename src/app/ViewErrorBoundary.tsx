import { AlertTriangle, RotateCcw } from 'lucide-react';
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';

interface ViewErrorBoundaryProps {
  sectionKey: string;
  children: ReactNode;
}

interface ViewErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  failedSectionKey: string;
}

const GENERIC_VIEW_ERROR_MESSAGE =
  'Ocurrió un error al renderizar esta vista.';

/**
 * Isolates rendering failures inside an individual view (Stats, Notes, Review, Library)
 * so the navigation sidebar and other sections remain usable.
 */
export class ViewErrorBoundary extends Component<
  ViewErrorBoundaryProps,
  ViewErrorBoundaryState
> {
  override state: ViewErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
    failedSectionKey: '',
  };

  static getDerivedStateFromError(error: Error): Partial<ViewErrorBoundaryState> {
    return {
      hasError: true,
      errorMessage: import.meta.env.DEV
        ? error.message || GENERIC_VIEW_ERROR_MESSAGE
        : GENERIC_VIEW_ERROR_MESSAGE,
    };
  }

  static getDerivedStateFromProps(
    props: ViewErrorBoundaryProps,
    state: ViewErrorBoundaryState,
  ): Partial<ViewErrorBoundaryState> | null {
    if (state.hasError && state.failedSectionKey !== props.sectionKey) {
      return {
        hasError: false,
        errorMessage: '',
        failedSectionKey: props.sectionKey,
      };
    }
    if (!state.hasError && state.failedSectionKey !== props.sectionKey) {
      return { failedSectionKey: props.sectionKey };
    }
    return null;
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    if (import.meta.env.DEV) {
      console.error(
        `[ViewErrorBoundary:${this.props.sectionKey}]`,
        error,
        info.componentStack,
      );
    }
  }

  private handleRetry = () => {
    this.setState({
      hasError: false,
      errorMessage: '',
      failedSectionKey: this.props.sectionKey,
    });
  };

  override render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          className="flex min-h-[320px] flex-col items-center justify-center gap-3 px-6 py-12 text-center"
        >
          <div className="flex size-10 items-center justify-center rounded-full border border-destructive/30 bg-destructive/10 text-destructive">
            <AlertTriangle className="size-5" />
          </div>
          <div className="max-w-md space-y-1">
            <h2 className="text-sm font-semibold text-foreground">
              No se pudo mostrar esta vista
            </h2>
            <p className="text-xs text-muted-foreground">
              {this.state.errorMessage}
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={this.handleRetry}
          >
            <RotateCcw className="size-3.5" />
            Reintentar vista
          </Button>
        </div>
      );
    }

    return this.props.children;
  }
}
