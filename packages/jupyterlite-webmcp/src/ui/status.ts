/**
 * A small status-bar item reporting what the browser agent can see and is
 * doing right now, with a click-to-open diagnostics popover.
 *
 * The persistent text deliberately does not repeat what the host agent's
 * own UI already shows (its tool list). Instead it answers a question the
 * host UI cannot: is an agent connected at all, and what is it doing in
 * *this* notebook right now.
 */
import { INotebookTracker, NotebookPanel } from '@jupyterlab/notebook';
import { Popup } from '@jupyterlab/statusbar';
import { Widget } from '@lumino/widgets';

import { ActivityLog } from '../activity/model';
import { WebMCPRegistry } from '../webmcp/register';
import {
  describeInFlight,
  describeLiveState,
  CellIndexResolver,
  LIVE_STATE_WINDOW_MS,
  summarize
} from './statusText';
import { describeRuntimeSupport, IRuntimeEnvironment } from './runtimeSupport';

export { describeInFlight, describeLiveState, summarize };
export type { CellIndexResolver };

function formatTime(iso: string): string {
  const d = new Date(iso);
  return d.toTimeString().slice(0, 8);
}

const POPUP_MARGIN_PX = 8;
const POPUP_MAX_WIDTH_PX = 390;

/**
 * Status-bar popup that clamps its positioned body inside the viewport bounds
 * `[8px .. viewport - 8px]` and clears any spurious `HoverBox` hidden state
 * caused by an initial off-edge offset on narrow viewports.
 */
export class BoundedPopup extends Popup {
  constructor(options: Omit<Popup.IOptions, 'startHidden'>) {
    super(options);
    this._bodyNode = options.body.node;
    this._anchorNode = options.anchor.node;
  }

  launch(): void {
    super.launch();
    this._clampToViewport();
  }

  protected onUpdateRequest(
    msg: Parameters<Popup['onUpdateRequest']>[0]
  ): void {
    super.onUpdateRequest(msg);
    this._clampToViewport();
  }

  private _clampToViewport(): void {
    if (typeof window === 'undefined') {
      return;
    }
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const node = this._bodyNode;
    const rect = node.getBoundingClientRect();
    if (vw > 0 && rect.width > 0) {
      const currentLeft = Number.parseFloat(node.style.left);
      const baseLeft = Number.isFinite(currentLeft) ? currentLeft : rect.left;
      const maxLeft = Math.max(
        POPUP_MARGIN_PX,
        vw - rect.width - POPUP_MARGIN_PX
      );
      const clampedLeft = Math.max(
        POPUP_MARGIN_PX,
        Math.min(baseLeft, maxLeft)
      );
      if (
        Math.abs(clampedLeft - baseLeft) > 0.5 ||
        rect.left < POPUP_MARGIN_PX ||
        rect.right > vw - POPUP_MARGIN_PX
      ) {
        node.style.left = `${Math.floor(clampedLeft)}px`;
      }
      const anchorRect = this._anchorNode.getBoundingClientRect();
      const anchorVisible =
        anchorRect.width > 0 &&
        anchorRect.height > 0 &&
        (vh <= 0 || (anchorRect.bottom > 0 && anchorRect.top < vh));
      if (
        anchorVisible &&
        (node.style.visibility === 'hidden' || node.style.zIndex === '-1000')
      ) {
        node.style.visibility = '';
        if (node.style.zIndex === '-1000') {
          node.style.zIndex = '';
        }
      }
    }
    if (vh > 0 && rect.height > 0) {
      const currentTop = Number.parseFloat(node.style.top);
      const baseTop = Number.isFinite(currentTop) ? currentTop : rect.top;
      const maxTop = Math.max(
        POPUP_MARGIN_PX,
        vh - rect.height - POPUP_MARGIN_PX
      );
      const clampedTop = Math.max(
        POPUP_MARGIN_PX,
        Math.min(baseTop, maxTop)
      );
      if (
        Math.abs(clampedTop - baseTop) > 0.5 ||
        rect.top < POPUP_MARGIN_PX ||
        rect.bottom > vh - POPUP_MARGIN_PX
      ) {
        node.style.top = `${Math.floor(clampedTop)}px`;
      }
    }
  }

  private _bodyNode: HTMLElement;
  private _anchorNode: HTMLElement;
}

/** Optional callbacks connecting the status diagnostics popup to the Agent UI. */
export interface IWebMCPStatusActions {
  /** Reveals the right-sidebar Agent panel. */
  openAgentPanel?: () => void;
  /** Runs the deterministic browser-only example proposal walkthrough. */
  stageExampleProposal?: () => void;
}

/**
 * A status-bar widget rendering a quiet summary of agent presence, and
 * opening a small diagnostics popover (availability, registered tools,
 * recent invocations) when clicked.
 */
export class WebMCPStatus extends Widget {
  /**
   * @param registry Drives availability/registration-error text.
   * @param activity Optional presence/activity log, used to derive the
   * brief live-state phrase shown while a tool call looks in flight.
   * @param tracker Optional notebook tracker, used only to resolve a
   * touched cell id to its current 1-based index for nicer live-state text
   * (e.g. `'cell 6'` instead of `'a cell'`); the status line degrades
   * gracefully without it.
   * @param actions Optional callbacks to reveal the Agent panel or start the
   * local walkthrough from inside the diagnostics popover.
   */
  constructor(
    registry: WebMCPRegistry,
    activity?: ActivityLog,
    tracker?: INotebookTracker,
    actions?: IWebMCPStatusActions
  ) {
    super();
    this._registry = registry;
    this._activity = activity ?? null;
    this._tracker = tracker ?? null;
    this._actions = actions ?? {};
    this.addClass('jp-webmcp-StatusItem');
    this.node.setAttribute('role', 'button');
    this.node.tabIndex = 0;
    this.node.setAttribute('aria-haspopup', 'dialog');
    this.node.setAttribute('aria-expanded', 'false');
    this.node.addEventListener('click', this._onClick);
    this.node.addEventListener('keydown', this._onKeyDown);
    registry.changed.connect(this._render, this);
    if (this._activity) {
      this._activity.changed.connect(this._onActivityChanged, this);
    }
    this._render();
  }

  dispose(): void {
    if (this.isDisposed) {
      return;
    }
    this.node.removeEventListener('click', this._onClick);
    this.node.removeEventListener('keydown', this._onKeyDown);
    if (this._liveTimer !== null) {
      clearTimeout(this._liveTimer);
      this._liveTimer = null;
    }
    this._disposePopup(false);
    super.dispose();
  }

  private _onActivityChanged = (): void => {
    if (this._liveTimer !== null) {
      clearTimeout(this._liveTimer);
      this._liveTimer = null;
    }
    this._render();
    // Re-render once more when the live phrase is due to expire, so the
    // status settles back to idle on its own rather than staying stale
    // until some unrelated signal happens to fire.
    this._liveTimer = setTimeout(() => {
      this._liveTimer = null;
      this._render();
    }, LIVE_STATE_WINDOW_MS + 50);
  };

  private _resolveCellIndex = (cellId: string): number | null => {
    try {
      const panel = this._tracker && this._tracker.currentWidget;
      if (!panel || panel.isDisposed) {
        return null;
      }
      const widgets = (panel as NotebookPanel).content.widgets;
      for (let i = 0; i < widgets.length; i++) {
        if (!widgets[i].isDisposed && widgets[i].model.id === cellId) {
          return i;
        }
      }
      return null;
    } catch {
      return null;
    }
  };

  private _render = (): void => {
    const state = this._registry.state;
    const latest =
      this._activity && this._activity.events.length > 0 ? this._activity.events[0] : null;
    // A genuinely in-flight call wins over the recently-finished heuristic,
    // so "running cell 6" is a fact rather than an inference.
    const live =
      describeInFlight(this._activity?.inFlight ?? [], this._resolveCellIndex) ??
      describeLiveState(latest, this._resolveCellIndex);
    const { text, title } = summarize(state, live);
    this.node.textContent = text;
    this.title.caption = title;
    // `this.title` is a Lumino `Title`, not a DOM node: it drives tab labels
    // and captions elsewhere in the shell, but nothing renders it as a
    // hovered tooltip on this status-bar item. Set the native `title`
    // attribute too so hovering the item actually shows something.
    this.node.title = title;
    this.node.setAttribute('aria-label', `${text}. ${title}`);
    this.node.classList.toggle('jp-webmcp-StatusItem-error', !!state.registrationError);
    this.node.classList.toggle(
      'jp-webmcp-StatusItem-unavailable',
      !state.registrationError && !state.available
    );
    this.node.classList.toggle(
      'jp-webmcp-StatusItem-live',
      !state.registrationError && state.available && !!live
    );
    this.node.classList.toggle(
      'jp-webmcp-StatusItem-ready',
      !state.registrationError && state.available && !live
    );
  };

  private _onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this._onClick();
    }
  };

  private _disposePopup(restoreFocus: boolean): void {
    if (!restoreFocus) {
      this._suppressPopupRestore?.();
    }
    const popup = this._popup;
    this._popup = null;
    this._suppressPopupRestore = null;
    if (popup && !popup.isDisposed) {
      popup.dispose();
    }
  }

  private _onClick = (): void => {
    try {
      this._disposePopup(false);
      const body = this._buildPopupBody();
      const anchorRect = this.node.getBoundingClientRect();
      const vw = typeof window !== 'undefined' ? window.innerWidth : 0;
      const align: 'left' | 'right' =
        vw > 0 && anchorRect.right < POPUP_MAX_WIDTH_PX + POPUP_MARGIN_PX
          ? 'left'
          : 'right';

      let allowRestore = true;
      // `BoundedPopup` keeps `hasDynamicSize: true` so the host tracks real
      // layout height while clamping horizontal/vertical bounds on narrow screens.
      const popup = new BoundedPopup({
        body,
        anchor: this,
        align,
        hasDynamicSize: true
      });
      this._popup = popup;
      this._suppressPopupRestore = () => {
        allowRestore = false;
      };

      popup.disposed.connect(() => {
        if (this._popup === popup) {
          this._popup = null;
          this._suppressPopupRestore = null;
        }
        if (!this.isDisposed) {
          this.node.setAttribute('aria-expanded', 'false');
        }
        if (!allowRestore || this.isDisposed || typeof document === 'undefined') {
          return;
        }
        const active = document.activeElement;
        if (
          !active ||
          active === document.body ||
          active === document.documentElement ||
          popup.node.contains(active) ||
          body.node.contains(active)
        ) {
          this.node.focus({ preventScroll: true });
        }
      });

      popup.launch();
      this.node.setAttribute('aria-expanded', 'true');
      body.node.focus({ preventScroll: true });
    } catch {
      // Diagnostics are a nicety; never let this throw.
    }
  };

  private _buildPopupBody(): Widget {
    const state = this._registry.state;
    const container = document.createElement('div');
    container.className = 'jp-webmcp-StatusPopup';
    container.setAttribute('role', 'dialog');
    container.setAttribute('aria-label', 'WebMCP status and diagnostics');
    container.tabIndex = -1;

    // Plain language first. What a reader wants to know is "can something
    // act on my notebook, and has it?" — not a schema dump. The tool names
    // stay, because an external verifier needs them, but they go last.
    const availability = document.createElement('div');
    availability.className = 'jp-webmcp-StatusPopup-availability';
    availability.textContent = state.registrationError
      ? 'Registration stopped after ' + state.toolCount + ' tools. The local example still works.'
      : state.available
        ? 'This page has published ' +
          state.toolNames.length +
          ' notebook tools. A compatible browser agent can use them.'
        : 'This browser does not support WebMCP, so this page has published no tools. ' +
          'Nothing can act on this notebook but you.';
    container.appendChild(availability);

    if (state.available && !state.registrationError) {
      const note = document.createElement('div');
      note.className = 'jp-webmcp-StatusPopup-note';
      note.textContent =
        'This page cannot wake, summon or notify an agent, and it does not know ' +
        'whether one is watching. You decide what any agent may touch, per cell ' +
        'and per notebook, from the Agent panel.';
      container.appendChild(note);
    } else if (!state.available && !state.registrationError) {
      const note = document.createElement('div');
      note.className = 'jp-webmcp-StatusPopup-note';
      note.textContent =
        'Python execution (Pyodide), comments, access locks, and the built-in ' +
        'local proposal walkthrough still work without a browser agent or API key.';
      container.appendChild(note);
    }

    const runtime = describeRuntimeSupport(
      typeof window === 'undefined' ? null : (window as IRuntimeEnvironment)
    );
    if (runtime.detail) {
      const runtimeNote = document.createElement('div');
      runtimeNote.className = 'jp-webmcp-StatusPopup-note';
      runtimeNote.setAttribute('data-runtime-support', runtime.level);
      runtimeNote.textContent = runtime.summary + '. ' + runtime.detail;
      container.appendChild(runtimeNote);
    }

    if (this._actions.openAgentPanel || this._actions.stageExampleProposal) {
      const actionBar = document.createElement('div');
      actionBar.className = 'jp-webmcp-StatusPopup-actions';

      if (this._actions.openAgentPanel) {
        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'jp-webmcp-btn';
        openBtn.textContent = 'Open Agent panel';
        openBtn.onclick = () => {
          this._disposePopup(false);
          this._actions.openAgentPanel?.();
        };
        actionBar.appendChild(openBtn);
      }

      if (this._actions.stageExampleProposal) {
        const exampleBtn = document.createElement('button');
        exampleBtn.type = 'button';
        exampleBtn.className = 'jp-webmcp-btn jp-webmcp-btn-primary';
        exampleBtn.textContent = 'Try example proposal';
        exampleBtn.onclick = () => {
          this._disposePopup(false);
          this._actions.stageExampleProposal?.();
        };
        actionBar.appendChild(exampleBtn);
      }

      container.appendChild(actionBar);
    }

    if (state.registrationError) {
      const error = document.createElement('div');
      error.className = 'jp-webmcp-StatusPopup-error';
      error.textContent = 'Error: ' + state.registrationError;
      container.appendChild(error);
    }

    const recentHeading = document.createElement('div');
    recentHeading.className = 'jp-webmcp-StatusPopup-heading';
    recentHeading.textContent = 'Recent invocations:';
    container.appendChild(recentHeading);

    if (state.recent.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'jp-webmcp-StatusPopup-empty';
      empty.textContent = 'None yet.';
      container.appendChild(empty);
    } else {
      const recentList = document.createElement('ul');
      recentList.className = 'jp-webmcp-StatusPopup-recent';
      for (const record of state.recent) {
        const item = document.createElement('li');

        const name = document.createElement('span');
        name.className = 'jp-webmcp-StatusPopup-name';
        name.textContent = formatTime(record.at) + ' ' + record.name;
        name.title = record.name;
        item.appendChild(name);

        const status = document.createElement('span');
        status.className = record.ok
          ? 'jp-webmcp-StatusPopup-ok'
          : 'jp-webmcp-StatusPopup-err';
        status.textContent =
          (record.ok ? 'ok' : record.errorCode || 'ERROR') + ' · ' + record.durationMs + 'ms';
        item.appendChild(status);

        recentList.appendChild(item);
      }
      container.appendChild(recentList);
    }

    if (state.toolNames.length > 0) {
      const toolsHeading = document.createElement('div');
      toolsHeading.className = 'jp-webmcp-StatusPopup-heading';
      toolsHeading.textContent = 'Tools (' + state.toolNames.length + '):';
      container.appendChild(toolsHeading);

      const toolsList = document.createElement('ul');
      toolsList.className = 'jp-webmcp-StatusPopup-tools';
      for (const name of state.toolNames) {
        const item = document.createElement('li');
        item.textContent = name;
        item.title = name;
        toolsList.appendChild(item);
      }
      container.appendChild(toolsList);
    }

    const widget = new Widget({ node: container });
    return widget;
  }

  private _popup: Popup | null = null;
  private _suppressPopupRestore: (() => void) | null = null;
  private _liveTimer: ReturnType<typeof setTimeout> | null = null;
  private _registry: WebMCPRegistry;
  private _activity: ActivityLog | null;
  private _tracker: INotebookTracker | null;
  private _actions: IWebMCPStatusActions;
}
