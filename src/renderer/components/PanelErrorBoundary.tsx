import React from 'react';
import { AlertTriangle } from 'lucide-react';
import { errorText, reportRendererError } from '../services/errorReport';

interface Props {
  /** The panel's name, shown on the card and in main.log ("Settings", "Explorer", "Pane"). */
  name: string;
  children: React.ReactNode;
  /** Dialogs: the card shows over a backdrop, with a Close button that calls this. */
  onClose?: () => void;
  /** The error clears when this changes (a dialog that is closed and opened again starts over). */
  resetKey?: unknown;
  /** The card's container, so it keeps the panel's place in the layout. */
  style?: React.CSSProperties;
}

interface State {
  error: unknown;
  failed: boolean;
  /** Bumped by "Reload this panel": the panel mounts again from scratch. */
  generation: number;
  resetKey: unknown;
}

/**
 * A crash inside one panel shows an error card in its place instead of unmounting the whole
 * window (React unmounts everything above an uncaught render error: the blank window).
 * The error goes to main.log.
 */
export class PanelErrorBoundary extends React.Component<Props, State> {
  state: State = { error: null, failed: false, generation: 0, resetKey: this.props.resetKey };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error, failed: true };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    if (props.resetKey === state.resetKey) return null;
    return { resetKey: props.resetKey, error: null, failed: false };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    reportRendererError(this.props.name, error, info.componentStack);
  }

  private reload = () => this.setState((s) => ({ error: null, failed: false, generation: s.generation + 1 }));

  private close = () => {
    this.setState({ error: null, failed: false });
    this.props.onClose?.();
  };

  render(): React.ReactNode {
    if (!this.state.failed) return <React.Fragment key={this.state.generation}>{this.props.children}</React.Fragment>;
    const { name, onClose, style } = this.props;
    const card = (
      <div className="panel-error" role="alert" aria-label={`${name} stopped working`}>
        <div className="panel-error-title">
          <AlertTriangle size={15} aria-hidden="true" />
          <span>{name} stopped working</span>
        </div>
        <p className="panel-error-hint">The rest of Unimux keeps running. The error is in main.log.</p>
        <pre className="panel-error-text">{errorText(this.state.error)}</pre>
        <div className="panel-error-actions">
          <button type="button" className="dialog-btn dialog-btn-primary" onClick={this.reload}>
            Reload this panel
          </button>
          {onClose && (
            <button type="button" className="dialog-btn" onClick={this.close}>
              Close
            </button>
          )}
        </div>
      </div>
    );
    if (onClose) {
      return (
        <div
          className="panel-error-backdrop"
          onKeyDown={(e) => {
            if (e.key === 'Escape') this.close();
          }}
        >
          {card}
        </div>
      );
    }
    return (
      <div className="panel-error-host" style={style}>
        {card}
      </div>
    );
  }
}
