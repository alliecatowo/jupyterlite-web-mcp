/**
 * Compact notebook-top walkthrough ribbon mounted into JupyterLab's official
 * `NotebookPanel.contentHeader` BoxPanel when the user arrives from the
 * landing page (`?webmcp_walkthrough=1`) or explicitly opens the guided bar.
 *
 * Works equally well on 390px phone screens (where the right sidebar is
 * collapsed so the notebook gets full width) and wide desktop screens.
 */
import { INotebookTracker, NotebookPanel } from '@jupyterlab/notebook';
import { ReactWidget } from '@jupyterlab/ui-components';
import { IDisposable } from '@lumino/disposable';
import { Signal } from '@lumino/signaling';
import * as React from 'react';

import { WebMCPRegistry } from '../webmcp/register';
import { WalkthroughController } from './controller';

/** Options accepted by {@link WalkthroughRibbonHost}. */
export interface IWalkthroughRibbonOptions {
  tracker: INotebookTracker;
  walkthrough: WalkthroughController;
  registry: WebMCPRegistry | null;
  openPanel: (tab?: 'activity' | 'comments' | 'access') => void;
}

class WalkthroughRibbonWidget extends ReactWidget {
  constructor(
    walkthrough: WalkthroughController,
    registry: WebMCPRegistry | null,
    openPanel: (tab?: 'activity' | 'comments' | 'access') => void
  ) {
    super();
    this._walkthrough = walkthrough;
    this._registry = registry;
    this._openPanel = openPanel;

    this.addClass('jp-webmcp-WalkthroughRibbon');
    this.node.setAttribute('role', 'region');
    this.node.setAttribute('aria-label', 'Guided proposal walkthrough');

    walkthrough.changed.connect(this._scheduleUpdate, this);
    if (registry) {
      registry.changed.connect(this._scheduleUpdate, this);
    }
  }

  dispose(): void {
    if (this.isDisposed) {
      return;
    }
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }
    if (this._fitFrame !== null) {
      cancelAnimationFrame(this._fitFrame);
      this._fitFrame = null;
    }
    Signal.disconnectReceiver(this);
    super.dispose();
  }

  protected onAfterAttach(msg: any): void {
    super.onAfterAttach(msg);
    this._scheduleFit();
  }

  protected onUpdateRequest(msg: any): void {
    super.onUpdateRequest(msg);
    this._scheduleFit();
  }

  private _scheduleFit(): void {
    if (this._fitFrame !== null) {
      cancelAnimationFrame(this._fitFrame);
    }
    this._fitFrame = requestAnimationFrame(() => {
      this._fitFrame = null;
      if (this.isDisposed) {
        return;
      }
      const inner = this.node.querySelector<HTMLElement>(
        '.jp-webmcp-ribbon-inner'
      );
      if (!inner) {
        return;
      }
      if (!this._resizeObserver && typeof ResizeObserver !== 'undefined') {
        // Never write layout from inside the observer callback. Setting the
        // ancestor's height and calling Lumino `fit()` here can resize the
        // observed element again in the same frame, which WebKit reports as
        // "ResizeObserver loop completed with undelivered notifications".
        // Re-measure on the next animation frame instead; `_applyHeight`
        // ignores unchanged heights, so this converges.
        this._resizeObserver = new ResizeObserver(() => this._scheduleFit());
        this._resizeObserver.observe(inner);
      }
      this._applyHeight(inner);
    });
  }

  private _applyHeight(inner: HTMLElement): void {
    if (this.isDisposed) {
      return;
    }
    const measured = Math.ceil(inner.scrollHeight);
    if (measured > 0 && measured !== this._lastHeight) {
      this._lastHeight = measured;
      this.node.style.minHeight = `${measured}px`;
      this.node.style.maxHeight = `${measured}px`;
      this.node.style.height = `${measured}px`;
      if (this.parent) {
        this.parent.fit();
        if (this.parent.parent) {
          this.parent.parent.fit();
        }
      }
    }
  }

  // Preserve keyboard position only for a toggle made inside this bar.
  // Sidebar controls keep their own focus.
  private _toggle = (event: React.MouseEvent<HTMLButtonElement>): void => {
    const trigger = event.currentTarget;
    const parent = this.parent;
    this._walkthrough.setRibbonVisible(!this._walkthrough.state.showRibbon);
    if (trigger === document.activeElement) {
      this._restoreFocus = button => {
        if (
          button &&
          !this.isDisposed &&
          this.parent === parent &&
          (document.activeElement === document.body ||
            document.activeElement === trigger) &&
          button.getClientRects().length
        ) {
          button.focus({ preventScroll: true });
        }
      };
    }
  };

  private _restoreFocus: ((button: HTMLButtonElement) => void) | null = null;

  private _actionRef = (button: HTMLButtonElement | null): void => {
    if (button && this._restoreFocus) {
      this._restoreFocus(button);
      this._restoreFocus = null;
    }
  };

  render(): JSX.Element {
    const wt = this._walkthrough.state;
    if (!wt.showRibbon) {
      return (
        <div className="jp-webmcp-ribbon-inner" data-phase="collapsed">
          <button
            ref={this._actionRef}
            type="button"
            className="jp-webmcp-btn jp-webmcp-ribbon-show"
            onClick={this._toggle}
          >
            Show notebook bar
          </button>
        </div>
      );
    }
    const match = this._walkthrough.inspectCurrent();
    const mcp = this._registry?.state ?? null;

    let connectionLabel = 'No browser agent API';
    let connectionTone = 'local';
    if (mcp?.registrationError) {
      connectionLabel = 'WebMCP error';
      connectionTone = 'error';
    } else if (mcp?.available) {
      connectionLabel = `WebMCP ready · ${mcp.toolCount} tools`;
      connectionTone = 'ready';
    }

    let headline = 'Local walkthrough · no API key needed';
    if (wt.phase === 'pending') {
      headline = 'Review the change below.';
    } else if (wt.message) {
      headline = wt.message;
    } else if (match.kind === 'ready') {
      headline = 'Try a local edit. No key needed.';
    } else if (match.kind === 'already-applied') {
      headline = match.message;
    } else if (match.kind === 'wrong-notebook') {
      headline =
        'Open customer-analysis.ipynb for the guided proposal walkthrough';
    }

    let primaryLabel = 'Try proposal';
    const primaryDisabled = this._walkthrough.isRunInFlight;
    let primaryAction = (): void => {
      void this._walkthrough.stageExampleProposal();
    };

    if (match.kind === 'wrong-notebook') {
      primaryLabel = 'Open sample';
      primaryAction = () => {
        void this._walkthrough.openSampleNotebook();
      };
    } else if (wt.phase === 'pending') {
      primaryLabel = 'Review edit';
      primaryAction = () => {
        void this._walkthrough.focusTargetCell();
      };
    } else if (primaryDisabled) {
      primaryLabel = 'Running…';
    } else if (wt.phase === 'blocked') {
      primaryLabel = 'Retry edit';
    } else if (wt.phase === 'executed') {
      primaryLabel = 'Run again';
      primaryAction = () => {
        void this._walkthrough.runVerifiedCells();
      };
    } else if (wt.phase === 'accepted' || match.kind === 'already-applied') {
      primaryLabel = 'Run sample';
      primaryAction = () => {
        void this._walkthrough.runVerifiedCells();
      };
    }

    return (
      <div className="jp-webmcp-ribbon-inner" data-phase={wt.phase}>
        <div className="jp-webmcp-ribbon-copy" aria-live="polite">
          <span className={`jp-webmcp-pill jp-webmcp-pill-${connectionTone}`}>
            <span className="jp-webmcp-dot" aria-hidden="true" />
            {connectionLabel}
          </span>
          <span className="jp-webmcp-ribbon-text">{headline}</span>
          {wt.outputPreview && wt.phase === 'executed' ? (
            <code className="jp-webmcp-ribbon-output">{wt.outputPreview}</code>
          ) : null}
        </div>
        <div className="jp-webmcp-ribbon-actions">
          <button
            type="button"
            className="jp-webmcp-btn jp-webmcp-btn-primary"
            ref={this._actionRef}
            aria-disabled={primaryDisabled}
            onClick={primaryDisabled ? undefined : primaryAction}
          >
            {primaryLabel}
          </button>
          <button
            type="button"
            className="jp-webmcp-btn jp-webmcp-ribbon-panel"
            onClick={() => this._openPanel()}
          >
            Agent panel
          </button>
          <button
            type="button"
            className="jp-webmcp-btn jp-webmcp-ribbon-close"
            aria-label="Hide walkthrough bar"
            title="Hide walkthrough bar"
            onClick={this._toggle}
          >
            ×
          </button>
        </div>
      </div>
    );
  }

  private _scheduleUpdate = (): void => {
    this.update();
  };

  private _walkthrough: WalkthroughController;
  private _registry: WebMCPRegistry | null;
  private _openPanel: (tab?: 'activity' | 'comments' | 'access') => void;
  private _resizeObserver: ResizeObserver | null = null;
  private _fitFrame: number | null = null;
  private _lastHeight = 0;
}

/**
 * Attaches and detaches a {@link WalkthroughRibbonWidget} inside the active
 * `NotebookPanel.contentHeader` once the guide has been opened.
 */
export class WalkthroughRibbonHost implements IDisposable {
  constructor(options: IWalkthroughRibbonOptions) {
    this._tracker = options.tracker;
    this._walkthrough = options.walkthrough;
    this._widget = new WalkthroughRibbonWidget(
      options.walkthrough,
      options.registry,
      options.openPanel
    );

    this._tracker.currentChanged.connect(this._sync, this);
    this._walkthrough.changed.connect(this._sync, this);
    this._sync();
  }

  get isDisposed(): boolean {
    return this._isDisposed;
  }

  dispose(): void {
    if (this._isDisposed) {
      return;
    }
    this._isDisposed = true;
    this._tracker.currentChanged.disconnect(this._sync, this);
    this._walkthrough.changed.disconnect(this._sync, this);
    this._detach();
    this._widget.dispose();
  }

  private _sync = (): void => {
    if (this._isDisposed) {
      return;
    }
    try {
      const panel = this._tracker.currentWidget;
      // Skip and ordinary notebook entry must leave the header untouched.
      this._hasOpened ||= this._walkthrough.state.showRibbon;
      if (!this._hasOpened || !panel || panel.isDisposed) {
        this._detach();
        return;
      }
      if (
        this._attachedPanel === panel &&
        this._widget.parent === panel.contentHeader
      ) {
        return;
      }
      this._detach();
      panel.contentHeader.insertWidget(0, this._widget);
      this._attachedPanel = panel;
    } catch {
      // Presentation only: never propagate layout surprises.
    }
  };

  private _detach(): void {
    const parent = this._widget.parent;
    if (parent) {
      const grandParent = parent.parent;
      this._widget.parent = null;
      parent.fit();
      if (grandParent) {
        grandParent.fit();
      }
    }
    this._attachedPanel = null;
  }

  private _hasOpened = false;
  private _isDisposed = false;
  private _tracker: INotebookTracker;
  private _walkthrough: WalkthroughController;
  private _widget: WalkthroughRibbonWidget;
  private _attachedPanel: NotebookPanel | null = null;
}
