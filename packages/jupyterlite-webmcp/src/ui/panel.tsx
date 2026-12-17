/**
 * The single right-sidebar Agent panel: one place to see browser WebMCP
 * capability detection, try the browser-only deterministic proposal
 * walkthrough, switch Direct/Propose mode, and inspect Activity, Comments,
 * and per-cell/notebook Access controls.
 */
import { JupyterFrontEnd } from '@jupyterlab/application';
import { INotebookTracker } from '@jupyterlab/notebook';
import { LabIcon, ReactWidget } from '@jupyterlab/ui-components';
import { Signal } from '@lumino/signaling';
import * as React from 'react';

import { AccessOverview } from '../access/overview';
import { AccessSection } from '../access/panel';
import { ActivityLog } from '../activity/model';
import { ActivitySection } from '../activity/panel';
import { activateRestoredMainWidget } from '../jupyter/restored';
import { isCompactViewport, isNarrowViewport } from '../jupyter/viewport';
import { ProposeStore } from '../propose/store';
import { CommentsFilter, CommentsSection } from '../review/panel';
import { ReviewStore } from '../review/storage';
import { WalkthroughController } from '../walkthrough/controller';
import { WebMCPRegistry } from '../webmcp/register';

const panelIcon = new LabIcon({
  name: 'jupyterlite-webmcp:panel',
  svgstr:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="16" height="16">' +
    '<circle class="jp-icon3" fill="none" stroke="currentColor" stroke-width="2" cx="12" cy="8" r="4"/>' +
    '<path class="jp-icon3" fill="none" stroke="currentColor" stroke-width="2" ' +
    'd="M4 20c0-4.4 3.6-7 8-7s8 2.6 8 7"/>' +
    '</svg>'
});

/** The panel's three sections, shown one at a time. */
export type PanelTab = 'activity' | 'comments' | 'access';

const TABS: readonly PanelTab[] = ['activity', 'comments', 'access'];

const TAB_LABELS: Record<PanelTab, string> = {
  activity: 'Activity',
  comments: 'Comments',
  access: 'Access'
};

/** Options accepted by the {@link WebMcpPanel} constructor. */
export interface IWebMcpPanelOptions {
  /** The application, used for panel commands and collapsing on narrow viewports. */
  app: JupyterFrontEnd;
  /** Tracks the current notebook. */
  tracker: INotebookTracker;
  /** Where review threads are read from and written to. */
  store: ReviewStore;
  /** Where activity events are read from. */
  log: ActivityLog;
  /** Computes the per-cell access overview. */
  access: AccessOverview;
  /** The Direct/Propose mode toggle and pending-proposal state machine. */
  propose: ProposeStore;
  /** Optional live WebMCP registry for capability detection and status. */
  registry?: WebMCPRegistry | null;
  /** Optional browser-only deterministic proposal walkthrough controller. */
  walkthrough?: WalkthroughController | null;
}

/**
 * A `ReactWidget` shown in the right sidebar, tabbing between the Activity,
 * Comments and Access sections for the notebook that is currently active.
 */
export class WebMcpPanel extends ReactWidget {
  constructor(options: IWebMcpPanelOptions) {
    super();
    this._app = options.app;
    this._tracker = options.tracker;
    this._store = options.store;
    this._log = options.log;
    this._access = options.access;
    this._propose = options.propose;
    this._registry = options.registry ?? null;
    this._walkthrough = options.walkthrough ?? null;

    this.id = 'jupyterlite-webmcp-panel';
    this.addClass('jp-webmcp-Panel');
    this.node.tabIndex = -1;
    this.title.caption = 'Agent';
    this.title.label = '';
    this.title.icon = panelIcon;

    this._tracker.currentChanged.connect(this._scheduleUpdate, this);
    this._store.changed.connect(this._scheduleUpdate, this);
    this._log.changed.connect(this._scheduleUpdate, this);
    this._access.changed.connect(this._scheduleUpdate, this);
    this._propose.changed.connect(this._scheduleUpdate, this);
    this._registry?.changed.connect(this._scheduleUpdate, this);
    this._walkthrough?.changed.connect(this._scheduleUpdate, this);

    if (typeof this.node.addEventListener === 'function') {
      this.node.addEventListener('keydown', this._onNodeKeyDown);
    }
  }

  /** Currently active section tab. */
  get activeTab(): PanelTab {
    return this._tab;
  }

  /** Switches to `tab`, re-rendering immediately. */
  activateTab(tab: PanelTab): void {
    this._tab = tab;
    this.update();
  }

  /** Clears any saved external opener target (e.g. after a viewport-driven collapse). */
  clearReturnFocusTarget(): void {
    this._returnFocusTarget = null;
  }

  /**
   * Requests one-shot keyboard focus inside the panel on its next activation,
   * remembering an external opener so Close can return focus cleanly.
   */
  requestFocus(returnTo?: HTMLElement | null, targetTab?: PanelTab): void {
    if (!returnTo || !this.node.contains(returnTo)) {
      this._returnFocusTarget =
        returnTo &&
        (typeof document === 'undefined' || returnTo !== document.body) &&
        typeof returnTo.focus === 'function'
          ? returnTo
          : null;
    }
    this._focusOnActivate = true;
    this._pendingFocusTab = targetTab ?? null;
  }

  protected onBeforeShow(
    msg: Parameters<ReactWidget['onBeforeShow']>[0]
  ): void {
    super.onBeforeShow(msg);
    this._collapseOppositeSidebarIfCompact();
  }

  protected onActivateRequest(
    msg: Parameters<ReactWidget['onActivateRequest']>[0]
  ): void {
    super.onActivateRequest(msg);
    this._collapseOppositeSidebarIfCompact();

    const activeEl =
      typeof document !== 'undefined' && document.activeElement
        ? (document.activeElement as HTMLElement)
        : null;
    const openedFromRightRail =
      !this._focusOnActivate &&
      isNarrowViewport() &&
      this._isRightRailTab(activeEl);

    if (!this._focusOnActivate && !openedFromRightRail) {
      return;
    }
    this._focusOnActivate = false;
    const targetTab = this._pendingFocusTab ?? this._tab;
    this._pendingFocusTab = null;
    this._focusPanelControl(targetTab);
  }

  dispose(): void {
    if (this.isDisposed) {
      return;
    }
    if (typeof this.node.removeEventListener === 'function') {
      this.node.removeEventListener('keydown', this._onNodeKeyDown);
    }
    this._returnFocusTarget = null;
    this._focusOnActivate = false;
    this._pendingFocusTab = null;
    Signal.disconnectReceiver(this);
    super.dispose();
  }

  render(): JSX.Element {
    return this._renderBody();
  }

  private _scheduleUpdate = (): void => {
    this.update();
  };

  private _setFilter = (filter: CommentsFilter): void => {
    this._filter = filter;
    this.update();
  };

  private _toggleWalkthroughExpanded = (): void => {
    this._walkthroughExpanded = !this._walkthroughExpanded;
    this.update();
  };

  private _collapseOppositeSidebarIfCompact(): void {
    if (!isCompactViewport()) {
      return;
    }
    try {
      const shell = this._app.shell as JupyterFrontEnd.IShell & {
        collapseLeft?: () => void;
      };
      shell.collapseLeft?.();
    } catch {
      // Presentation only.
    }
  }

  private _isRightRailTab(el: HTMLElement | null): boolean {
    if (!el || typeof el.closest !== 'function') {
      return false;
    }
    const tab = el.closest('.lm-TabBar-tab') as HTMLElement | null;
    if (!tab) {
      return false;
    }
    const dataId =
      tab.dataset?.id ??
      (typeof tab.getAttribute === 'function'
        ? tab.getAttribute('data-id')
        : null);
    if (dataId !== this.id) {
      return false;
    }
    return Boolean(tab.closest('.jp-mod-right') && tab.closest('.jp-SideBar'));
  }

  private _onNodeKeyDown = (event: KeyboardEvent): void => {
    if (
      event.key !== 'Escape' ||
      event.defaultPrevented ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    ) {
      return;
    }
    if (!isNarrowViewport()) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    this._collapseSidebar();
  };

  private _focusPanelControl(targetTab: PanelTab): void {
    const pick = (): HTMLElement | null => {
      const tabButton = this.node.querySelector<HTMLElement>(
        `#jp-webmcp-tab-${targetTab}`
      );
      if (tabButton && !tabButton.closest?.('.lm-mod-hidden')) {
        return tabButton;
      }
      const closeButton = this.node.querySelector<HTMLElement>(
        '.jp-webmcp-panelClose'
      );
      if (closeButton && !closeButton.closest?.('.lm-mod-hidden')) {
        return closeButton;
      }
      return null;
    };

    const immediate = pick();
    if (immediate) {
      immediate.focus({ preventScroll: true });
      return;
    }
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        if (this.isDisposed || this.isHidden) {
          return;
        }
        const deferred = pick() ?? this.node;
        deferred.focus({ preventScroll: true });
      });
    } else {
      this.node.focus({ preventScroll: true });
    }
  }

  private _isVisibleExternalTarget(el: HTMLElement | null): el is HTMLElement {
    if (!el || el.hidden || el.isConnected === false || this.node.contains(el)) {
      return false;
    }
    if (
      typeof el.closest === 'function' &&
      el.closest('.lm-mod-hidden, [hidden]')
    ) {
      return false;
    }
    if (
      typeof window !== 'undefined' &&
      typeof window.getComputedStyle === 'function'
    ) {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') {
        return false;
      }
    }
    if (
      typeof el.getClientRects === 'function' &&
      el.getClientRects().length === 0
    ) {
      return false;
    }
    return typeof el.focus === 'function';
  }

  private _collapseSidebar = (): void => {
    const savedTarget = this._returnFocusTarget;
    this._returnFocusTarget = null;
    try {
      const shell = this._app.shell as JupyterFrontEnd.IShell & {
        collapseRight?: () => void;
      };
      shell.collapseRight?.();

      if (typeof document === 'undefined') {
        return;
      }
      const active = document.activeElement;
      const needsRestore =
        !active ||
        active === document.body ||
        active === document.documentElement ||
        this.node.contains(active) ||
        Boolean(
          typeof (active as HTMLElement).closest === 'function' &&
            (active as HTMLElement).closest('.lm-mod-hidden')
        );
      if (!needsRestore) {
        return;
      }

      if (this._isVisibleExternalTarget(savedTarget)) {
        savedTarget.focus({ preventScroll: true });
        return;
      }

      const ribbonPanelBtn = document.querySelector<HTMLElement>(
        '.jp-webmcp-ribbon-panel'
      );
      if (this._isVisibleExternalTarget(ribbonPanelBtn)) {
        ribbonPanelBtn.focus({ preventScroll: true });
        return;
      }

      const current = this._tracker.currentWidget;
      if (current && !current.isDisposed && current.isAttached && current.isVisible) {
        shell.activateById(current.id);
        const cellTarget =
          current.content?.activeCell?.node ?? current.content?.node ?? current.node;
        if (cellTarget && typeof cellTarget.focus === 'function') {
          cellTarget.focus({ preventScroll: true });
        }
        return;
      }

      const rightAgentTab = document.querySelector<HTMLElement>(
        `.jp-SideBar.jp-mod-right .lm-TabBar-tab[data-id="${this.id}"]`
      );
      if (this._isVisibleExternalTarget(rightAgentTab)) {
        rightAgentTab.focus({ preventScroll: true });
        return;
      }

      activateRestoredMainWidget(this._app.shell, this._tracker);
    } catch {
      // Presentation only.
    }
  };

  private _onTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number): void => {
    let next: number | null = null;
    if (event.key === 'ArrowRight') {
      next = (index + 1) % TABS.length;
    } else if (event.key === 'ArrowLeft') {
      next = (index - 1 + TABS.length) % TABS.length;
    } else if (event.key === 'Home') {
      next = 0;
    } else if (event.key === 'End') {
      next = TABS.length - 1;
    }
    if (next === null) {
      return;
    }
    event.preventDefault();
    const tab = TABS[next];
    const el = this.node.querySelector<HTMLButtonElement>(`#jp-webmcp-tab-${tab}`);
    el?.focus();
    this.activateTab(tab);
  };

  private _renderBody(): JSX.Element {
    const panel = this._tracker.currentWidget;
    const notebookName = panel ? panel.context.path.split('/').pop() || panel.context.path : 'No notebook open';
    const pendingCount = this._propose.pending.length;

    const openComments = panel
      ? this._store.listThreads(panel, { status: 'open' }).length
      : 0;
    const restrictedCells = panel
      ? this._access.rows(panel).filter(r => r.access !== 'write').length
      : 0;

    const counts: Record<PanelTab, number> = {
      activity: this._log.events.length,
      comments: openComments,
      access: restrictedCells
    };

    return (
      <div className="jp-webmcp-Panel-body">
        <div className="jp-webmcp-header">
          <div className="jp-webmcp-header-title">
            <span className="jp-webmcp-brandMark" aria-hidden="true">
              MCP
            </span>
            <div className="jp-webmcp-header-meta">
              <span className="jp-webmcp-header-label">Agent</span>
              <span className="jp-webmcp-header-file" title={notebookName}>
                {notebookName}
              </span>
            </div>
          </div>
          <button
            type="button"
            className="jp-webmcp-btn jp-webmcp-panelClose"
            aria-label="Close Agent panel"
            title="Collapse Agent panel"
            onClick={this._collapseSidebar}
          >
            Close
          </button>
        </div>

        {this._renderConnectionCard()}

        <div className="jp-webmcp-modeCard">
          <div className="jp-webmcp-modeRow">
            <div role="group" aria-label="Cell update mode" className="jp-webmcp-modeChoices">
              {(['direct', 'propose'] as const).map(mode => (
                <button
                  key={mode}
                  type="button"
                  aria-label={mode === 'propose' ? 'Propose mode' : 'Direct mode'}
                  aria-pressed={this._propose.mode === mode}
                  className={'jp-webmcp-btn jp-webmcp-modeToggle' +
                    (this._propose.mode === mode ? ' jp-mod-selected' : '')}
                  onClick={() => this._propose.setMode(mode)}
                >
                  {mode === 'propose' ? 'Propose' : 'Direct'}
                </button>
              ))}
            </div>
            {pendingCount > 0 ? (
              <span className="jp-webmcp-pill jp-webmcp-pill-pending">
                {pendingCount} pending
              </span>
            ) : null}
          </div>
          <div className="jp-webmcp-modeHint">
            {this._propose.mode === 'propose'
              ? 'Review cell updates inline. Other tools still run immediately.'
              : 'Cell updates apply immediately. Select Propose mode to review them first.'}
          </div>
        </div>

        {this._walkthrough ? this._renderWalkthroughCard() : null}

        <div className="jp-webmcp-tabs" role="tablist" aria-label="Agent panel sections">
          {TABS.map((tab, index) => {
            const selected = this._tab === tab;
            const count = counts[tab];
            return (
              <button
                key={tab}
                id={`jp-webmcp-tab-${tab}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`jp-webmcp-tabpanel-${tab}`}
                tabIndex={selected ? 0 : -1}
                className={'jp-webmcp-btn jp-webmcp-tab' + (selected ? ' jp-mod-selected' : '')}
                onClick={() => this.activateTab(tab)}
                onKeyDown={event => this._onTabKeyDown(event, index)}
              >
                <span>{TAB_LABELS[tab]}</span>
                {count > 0 ? (
                  <span className="jp-webmcp-tabCount" aria-hidden="true">
                    {count}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>

        <div
          id={`jp-webmcp-tabpanel-${this._tab}`}
          role="tabpanel"
          aria-labelledby={`jp-webmcp-tab-${this._tab}`}
          className="jp-webmcp-Panel-section"
        >
          {this._renderSection()}
        </div>
      </div>
    );
  }

  private _renderConnectionCard(): JSX.Element {
    const state = this._registry?.state ?? null;

    if (state?.registrationError) {
      return (
        <section
          className="jp-webmcp-card jp-webmcp-connection jp-webmcp-connection-error"
          aria-label="WebMCP connection status"
        >
          <div className="jp-webmcp-connection-head">
            <span className="jp-webmcp-pill jp-webmcp-pill-error">
              <span className="jp-webmcp-dot" aria-hidden="true" />
              Registration error
            </span>
          </div>
          <p className="jp-webmcp-card-copy">
            Registration stopped after {state.toolCount} tools. <code>{state.registrationError}</code>
            {' '}The local example still works without an agent.
          </p>
        </section>
      );
    }

    if (state?.available) {
      return (
        <section
          className="jp-webmcp-card jp-webmcp-connection jp-webmcp-connection-ready"
          aria-label="WebMCP connection status"
        >
          <div className="jp-webmcp-connection-head">
            <span className="jp-webmcp-pill jp-webmcp-pill-ready">
              <span className="jp-webmcp-dot" aria-hidden="true" />
              WebMCP ready · {state.toolCount} tools
            </span>
          </div>
          <p className="jp-webmcp-card-copy">
            Compatible browser agents in this tab can call these tools. This page cannot wake or
            summon an agent on its own.
          </p>
        </section>
      );
    }

    return (
      <section
        className="jp-webmcp-card jp-webmcp-connection jp-webmcp-connection-local"
        aria-label="WebMCP connection status"
      >
        <div className="jp-webmcp-connection-head">
          <span className="jp-webmcp-pill jp-webmcp-pill-local">
            <span className="jp-webmcp-dot" aria-hidden="true" />
            No browser agent API
          </span>
        </div>
        <p className="jp-webmcp-card-copy">
          Try a built-in proposal and run Python here without an API key. This browser
          cannot connect to a WebMCP agent.
        </p>
        <details className="jp-webmcp-details">
          <summary>How to connect an agent</summary>
          <p className="jp-webmcp-details-copy">
            Use a browser and agent that support <code>document.modelContext</code>.
            Once the tools register, ask your agent to suggest a cell update in Propose mode.
          </p>
        </details>
      </section>
    );
  }

  private _renderWalkthroughCard(): JSX.Element {
    const controller = this._walkthrough!;
    const wt = controller.state;
    const match = controller.inspectCurrent();

    const step1Done =
      wt.phase === 'pending' ||
      wt.phase === 'accepted' ||
      wt.phase === 'running' ||
      wt.phase === 'executed' ||
      match.kind === 'already-applied';
    const step2Done =
      wt.phase === 'accepted' ||
      wt.phase === 'running' ||
      wt.phase === 'executed' ||
      match.kind === 'already-applied';
    const step3Done = wt.phase === 'executed';

    let primaryLabel = 'Stage example proposal';
    const primaryDisabled = controller.isRunInFlight;
    let primaryAction = (): void => {
      void controller.stageExampleProposal();
    };

    if (match.kind === 'wrong-notebook') {
      primaryLabel = 'Open customer-analysis.ipynb';
      primaryAction = () => {
        void controller.openSampleNotebook();
      };
    } else if (wt.phase === 'pending') {
      primaryLabel = 'Jump to inline diff';
      primaryAction = () => {
        void controller.focusTargetCell();
      };
    } else if (primaryDisabled) {
      primaryLabel = 'Running in Pyodide…';
    } else if (wt.phase === 'blocked') {
      primaryLabel = 'Retry proposal';
    } else if (wt.phase === 'executed') {
      primaryLabel = 'Run setup and conversion again';
      primaryAction = () => {
        void controller.runVerifiedCells();
      };
    } else if (wt.phase === 'accepted' || match.kind === 'already-applied') {
      primaryLabel = 'Run setup and conversion';
      primaryAction = () => {
        void controller.runVerifiedCells();
      };
    }

    const followUp =
      match.kind === 'already-applied' && match.followUpCandidate ? match.followUpCandidate : null;

    return (
      <section
        className="jp-webmcp-card jp-webmcp-walkthroughCard"
        aria-label="Local proposal walkthrough"
      >
        <div className="jp-webmcp-walkthrough-head">
          <div>
            <div className="jp-webmcp-walkthrough-title">Try proposal review</div>
            <div className="jp-webmcp-walkthrough-sub">
              Local example · no API key
            </div>
          </div>
          <button
            type="button"
            className="jp-webmcp-btn jp-webmcp-btn-ghost"
            aria-expanded={this._walkthroughExpanded}
            onClick={this._toggleWalkthroughExpanded}
          >
            {this._walkthroughExpanded ? 'Hide' : 'Show'}
          </button>
        </div>

        {this._walkthroughExpanded ? (
          <div className="jp-webmcp-walkthrough-body">
            <ol className="jp-webmcp-stepper" aria-label="Walkthrough progress">
              <li className={step1Done ? 'is-done' : ''}>
                <span className="jp-webmcp-stepDot" aria-hidden="true">
                  1
                </span>
                <span>Stage</span>
              </li>
              <li className={step2Done ? 'is-done' : wt.phase === 'pending' ? 'is-active' : ''}>
                <span className="jp-webmcp-stepDot" aria-hidden="true">
                  2
                </span>
                <span>Review</span>
              </li>
              <li className={step3Done ? 'is-done' : wt.phase === 'running' ? 'is-active' : ''}>
                <span className="jp-webmcp-stepDot" aria-hidden="true">
                  3
                </span>
                <span>Run</span>
              </li>
            </ol>

            {wt.message ? (
              <div
                className={`jp-webmcp-walkthrough-status jp-webmcp-walkthrough-status-${wt.phase}`}
                role="status"
                aria-live="polite"
              >
                <div className="jp-webmcp-walkthrough-statusTitle">{wt.message}</div>
                {wt.detail ? (
                  <div className="jp-webmcp-walkthrough-statusDetail">{wt.detail}</div>
                ) : null}
                {wt.outputPreview && (wt.phase === 'executed' || wt.phase === 'error') ? (
                  <pre className="jp-webmcp-walkthrough-output">{wt.outputPreview}</pre>
                ) : null}
              </div>
            ) : (
              <p className="jp-webmcp-card-copy">
                {match.kind === 'wrong-notebook'
                  ? 'Open customer-analysis.ipynb to stage a deterministic diff against conversion-rate through the real Propose/Deny review banner.'
                  : match.kind === 'customized'
                    ? match.message
                    : 'Compare two ways to calculate conversion. Deny the change or accept it and run the updated cell.'}
              </p>
            )}

            <div className="jp-webmcp-walkthrough-actions">
              <button
                type="button"
                className="jp-webmcp-btn jp-webmcp-btn-primary jp-webmcp-walkthrough-primary"
                aria-disabled={primaryDisabled}
                onClick={primaryDisabled ? undefined : primaryAction}
              >
                {primaryLabel}
              </button>

              {wt.phase === 'blocked' && (
                <button type="button" className="jp-webmcp-btn" onClick={() => this.activateTab('access')}>
                  Open Access rules
                </button>
              )}
              {followUp && wt.phase !== 'pending' && !primaryDisabled ? (
                <button
                  type="button"
                  className="jp-webmcp-btn"
                  onClick={() => {
                    void controller.stageExampleProposal({ useFollowUp: true });
                  }}
                >
                  Stage zero-guard example
                </button>
              ) : null}

              <button
                type="button"
                className="jp-webmcp-btn jp-webmcp-btn-ghost"
                onClick={() => controller.setRibbonVisible(!wt.showRibbon)}
              >
                {wt.showRibbon ? 'Hide notebook bar' : 'Show notebook bar'}
              </button>
            </div>
          </div>
        ) : null}
      </section>
    );
  }

  private _renderSection(): JSX.Element {
    switch (this._tab) {
      case 'activity':
        return <ActivitySection tracker={this._tracker} log={this._log} />;
      case 'access':
        return <AccessSection tracker={this._tracker} overview={this._access} />;
      default:
        return (
          <CommentsSection
            tracker={this._tracker}
            store={this._store}
            filter={this._filter}
            onFilterChange={this._setFilter}
            onAddComment={() => {
              void this._app.commands.execute('jupyterlite-webmcp:add-comment');
            }}
          />
        );
    }
  }

  private _tab: PanelTab = 'activity';
  private _filter: CommentsFilter = 'open';
  private _walkthroughExpanded = true;
  private _returnFocusTarget: HTMLElement | null = null;
  private _focusOnActivate = false;
  private _pendingFocusTab: PanelTab | null = null;
  private _app: JupyterFrontEnd;
  private _tracker: INotebookTracker;
  private _store: ReviewStore;
  private _log: ActivityLog;
  private _access: AccessOverview;
  private _propose: ProposeStore;
  private _registry: WebMCPRegistry | null;
  private _walkthrough: WalkthroughController | null;
}
