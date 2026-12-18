import { Component, type ErrorInfo, type ReactNode } from 'react';

/** Shows a message with a reload button instead of a blank page when rendering fails. */
export default class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('MC Console crashed while rendering', error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <main className="login">
        <div className="panel" role="alert" style={{ maxWidth: 480, display: 'grid', gap: 12 }}>
          <h1 className="dialog-title">Something went wrong</h1>
          <p className="sub">MC Console ran into an error while showing this page. Reloading usually helps.</p>
          <p className="mono" style={{ fontSize: 12, overflowWrap: 'anywhere' }}>{this.state.error.message}</p>
          <div>
            <button type="button" className="btn primary" onClick={() => window.location.reload()}>
              Reload
            </button>
          </div>
        </div>
      </main>
    );
  }
}
