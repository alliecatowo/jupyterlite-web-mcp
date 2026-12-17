/**
 * Responsive viewport breakpoint helpers and narrow-viewport sidebar collapse
 * with keyboard focus preservation (Issue #108).
 *
 * Kept pure with minimal DOM/shell interfaces so layout transitions can be
 * verified deterministically in unit tests without a full JupyterLab runtime.
 */
import {
  activateRestoredMainWidget,
  IFocusDocument,
  IFocusElement,
  IRestoredShell,
  IRestoredTracker,
  IRestoredWidget,
  selectRestoredMainWidget
} from './restored';

/**
 * Width threshold (CSS px) below which opening one sidebar should collapse
 * the opposite sidebar and startup should keep sidebars collapsed.
 */
export const COMPACT_VIEWPORT_MAX_WIDTH = 860;

/**
 * Narrow layout breakpoint (CSS px, aligned with `@media (max-width: 768px)`).
 * Crossing from wide (`> 768px`) to narrow (`<= 768px`) automatically
 * collapses open sidebars so an active notebook keeps full usable width.
 */
export const NARROW_VIEWPORT_MAX_WIDTH = 768;

/** Media query matching the narrow layout breakpoint (`<= 768px`). */
export const NARROW_VIEWPORT_QUERY = `(max-width: ${NARROW_VIEWPORT_MAX_WIDTH}px)`;

/** Minimal MediaQueryList change event surface. */
export interface IMediaQueryChangeEvent {
  readonly matches?: boolean;
}

/** Minimal MediaQueryList surface (modern `addEventListener` + legacy Safari `addListener`). */
export interface IViewportMediaQueryList {
  readonly matches: boolean;
  addEventListener?: (
    type: 'change',
    listener: (event: IMediaQueryChangeEvent) => void
  ) => void;
  removeEventListener?: (
    type: 'change',
    listener: (event: IMediaQueryChangeEvent) => void
  ) => void;
  addListener?: (listener: (event: IMediaQueryChangeEvent) => void) => void;
  removeListener?: (listener: (event: IMediaQueryChangeEvent) => void) => void;
}

/** Minimal Window surface needed for viewport queries and resize listeners. */
export interface IViewportWindow {
  readonly innerWidth?: number;
  matchMedia?: (query: string) => IViewportMediaQueryList;
  addEventListener?: (type: 'resize', listener: () => void) => void;
  removeEventListener?: (type: 'resize', listener: () => void) => void;
  getComputedStyle?: (el: any) => { display?: string; visibility?: string };
}

/** Minimal focusable DOM element surface used during focus restoration. */
export interface IViewportFocusElement extends IFocusElement {
  readonly id?: string;
  readonly hidden?: boolean;
  readonly isConnected?: boolean;
  readonly dataset?: { readonly id?: string };
  contains?(target: any): boolean;
  getClientRects?(): ArrayLike<unknown>;
  focus?(options?: { preventScroll?: boolean }): void;
  blur?(): void;
}

/** Minimal Document surface inspected when preserving focus across sidebar collapse. */
export interface IViewportDocument extends IFocusDocument {
  readonly activeElement: IViewportFocusElement | null | undefined;
  readonly body: IViewportFocusElement | null | undefined;
  readonly documentElement: IViewportFocusElement | null | undefined;
  querySelector?(selector: string): IViewportFocusElement | null;
}

/** Minimal notebook-like main widget surface for focus restoration. */
export interface INarrowMainWidget extends IRestoredWidget {
  readonly node?: IViewportFocusElement | null;
  readonly content?: {
    readonly node?: IViewportFocusElement | null;
    readonly activeCell?: {
      readonly node?: IViewportFocusElement | null;
    } | null;
  } | null;
}

/** Minimal shell surface needed to collapse sidebars and restore focus. */
export interface INarrowCollapseShell<
  T extends INarrowMainWidget = INarrowMainWidget
> extends IRestoredShell<T> {
  collapseLeft?: () => void;
  collapseRight?: () => void;
}

/** Options accepted by {@link observeNarrowViewport}. */
export interface INarrowViewportObserverOptions {
  /** Override `window` (defaults to global `window`). */
  window?: IViewportWindow | null;
  /** Called once each time the viewport crosses from `> 768px` to `<= 768px`. */
  onEnterNarrow: () => void;
  /** Called on viewport media/resize notifications with the current narrow state. */
  onResize?: (isNarrow: boolean) => void;
}

/** Disposable observer returned by {@link observeNarrowViewport}. */
export interface INarrowViewportObserver {
  readonly isNarrow: boolean;
  dispose(): void;
}

/** Options accepted by {@link collapseSidebarsForNarrowViewport}. */
export interface INarrowCollapseOptions<
  T extends INarrowMainWidget = INarrowMainWidget
> {
  shell: INarrowCollapseShell<T>;
  tracker?: IRestoredTracker<T> | null;
  /** Root node of the Agent panel (`WebMcpPanel.node`). */
  panelNode?: IViewportFocusElement | null;
  /** Widget id of the Agent panel, used to locate its right-rail tab fallback. */
  panelId?: string;
  /** Override `document` (defaults to global `document`). */
  document?: IViewportDocument | null;
  /** Override `window` (defaults to global `window`). */
  window?: Pick<IViewportWindow, 'getComputedStyle'> | null;
  /** Optional hook invoked immediately after sidebars collapse (e.g. clear stale opener ref). */
  onPanelCollapsed?: () => void;
}

function defaultWindow(): IViewportWindow | null {
  return typeof window !== 'undefined'
    ? (window as unknown as IViewportWindow)
    : null;
}

function defaultDocument(): IViewportDocument | null {
  return typeof document !== 'undefined'
    ? (document as unknown as IViewportDocument)
    : null;
}

/**
 * Return `true` when the viewport is at or below the narrow breakpoint (`<= 768px`).
 * Prefers `window.matchMedia('(max-width: 768px)')` and falls back to `window.innerWidth`.
 */
export function isNarrowViewport(
  win: IViewportWindow | null | undefined = defaultWindow()
): boolean {
  if (!win) {
    return false;
  }
  if (typeof win.matchMedia === 'function') {
    try {
      const mql = win.matchMedia(NARROW_VIEWPORT_QUERY);
      if (mql && typeof mql.matches === 'boolean') {
        return mql.matches;
      }
    } catch {
      // Fall back to innerWidth below.
    }
  }
  return (
    typeof win.innerWidth === 'number' &&
    win.innerWidth <= NARROW_VIEWPORT_MAX_WIDTH
  );
}

/**
 * Return `true` when the viewport is compact (`<= 860px`, or matches the narrow breakpoint).
 */
export function isCompactViewport(
  win: IViewportWindow | null | undefined = defaultWindow()
): boolean {
  if (!win) {
    return false;
  }
  if (isNarrowViewport(win)) {
    return true;
  }
  return (
    typeof win.innerWidth === 'number' &&
    win.innerWidth <= COMPACT_VIEWPORT_MAX_WIDTH
  );
}

/**
 * Observe crossing from wide (`> 768px`) to narrow (`<= 768px`) using
 * `window.matchMedia('(max-width: 768px)')` plus a `window` `resize` listener
 * fallback. Calls `onEnterNarrow` strictly on `wide -> narrow` transitions so
 * intentionally re-opening a panel while already narrow is never undone.
 */
export function observeNarrowViewport(
  options: INarrowViewportObserverOptions
): INarrowViewportObserver {
  const win = options.window === undefined ? defaultWindow() : options.window;
  let disposed = false;

  let mql: IViewportMediaQueryList | null = null;
  if (win && typeof win.matchMedia === 'function') {
    try {
      mql = win.matchMedia(NARROW_VIEWPORT_QUERY);
    } catch {
      mql = null;
    }
  }

  const readIsNarrow = (): boolean => {
    if (mql && typeof mql.matches === 'boolean') {
      return mql.matches;
    }
    return isNarrowViewport(win);
  };

  let wasNarrow = readIsNarrow();

  const handleViewportChange = (nowNarrow: boolean): void => {
    if (disposed) {
      return;
    }
    const enteredNarrow = !wasNarrow && nowNarrow;
    wasNarrow = nowNarrow;
    if (enteredNarrow) {
      options.onEnterNarrow();
    }
    options.onResize?.(nowNarrow);
  };

  const onMediaChange = (event: IMediaQueryChangeEvent): void => {
    const nowNarrow =
      typeof event?.matches === 'boolean' ? event.matches : readIsNarrow();
    handleViewportChange(nowNarrow);
  };

  const onWindowResize = (): void => {
    handleViewportChange(readIsNarrow());
  };

  let usedAddEventListener = false;
  let usedAddListener = false;
  if (mql) {
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onMediaChange);
      usedAddEventListener = true;
    } else if (typeof mql.addListener === 'function') {
      mql.addListener(onMediaChange);
      usedAddListener = true;
    }
  }

  let usedWindowResize = false;
  if (win && typeof win.addEventListener === 'function') {
    win.addEventListener('resize', onWindowResize);
    usedWindowResize = true;
  }

  return {
    get isNarrow(): boolean {
      return wasNarrow;
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      if (mql) {
        if (usedAddEventListener && typeof mql.removeEventListener === 'function') {
          mql.removeEventListener('change', onMediaChange);
        } else if (usedAddListener && typeof mql.removeListener === 'function') {
          mql.removeListener(onMediaChange);
        }
      }
      if (
        win &&
        usedWindowResize &&
        typeof win.removeEventListener === 'function'
      ) {
        win.removeEventListener('resize', onWindowResize);
      }
    }
  };
}

function matchesClosest(
  el: IViewportFocusElement | null | undefined,
  selector: string
): boolean {
  if (!el || typeof el.closest !== 'function') {
    return false;
  }
  try {
    return Boolean(el.closest(selector));
  } catch {
    return false;
  }
}

function isInsideCollapsedSidebar(
  el: IViewportFocusElement | null | undefined,
  panelNode?: IViewportFocusElement | null
): boolean {
  if (!el) {
    return false;
  }
  if (
    panelNode &&
    typeof panelNode.contains === 'function' &&
    panelNode.contains(el)
  ) {
    return true;
  }
  return (
    matchesClosest(el, '#jp-right-stack') ||
    matchesClosest(el, '#jp-left-stack') ||
    matchesClosest(el, '.jp-SideArea')
  );
}

function isInsideHidden(el: IViewportFocusElement | null | undefined): boolean {
  return matchesClosest(el, '.lm-mod-hidden') || matchesClosest(el, '[hidden]');
}

function isAtDocumentRoot(
  el: IViewportFocusElement | null | undefined,
  doc: IViewportDocument | null
): boolean {
  if (!el) {
    return true;
  }
  if (!doc) {
    return false;
  }
  return el === doc.body || el === doc.documentElement;
}

function isVisibleFocusableTarget(
  el: IViewportFocusElement | null | undefined,
  panelNode: IViewportFocusElement | null | undefined,
  win: Pick<IViewportWindow, 'getComputedStyle'> | null
): el is IViewportFocusElement {
  if (
    !el ||
    el.hidden ||
    el.isConnected === false ||
    isInsideCollapsedSidebar(el, panelNode) ||
    isInsideHidden(el)
  ) {
    return false;
  }
  if (win && typeof win.getComputedStyle === 'function') {
    const style = win.getComputedStyle(el);
    if (style?.display === 'none' || style?.visibility === 'hidden') {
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

function isFocusSettled(
  doc: IViewportDocument | null,
  panelNode?: IViewportFocusElement | null
): boolean {
  if (!doc) {
    return true;
  }
  const active = doc.activeElement;
  return (
    !isAtDocumentRoot(active, doc) &&
    !isInsideCollapsedSidebar(active, panelNode) &&
    !isInsideHidden(active)
  );
}

/**
 * Collapse both sidebars when crossing into the narrow layout breakpoint (`<= 768px`)
 * without disposing or resetting the Agent panel or walkthrough/proposal state.
 *
 * Preserves keyboard focus cleanly:
 * - If focus is already on a visible control outside the sidebars (e.g. a notebook
 *   cell, editor, or inline proposal banner), focus is left untouched.
 * - If focus was inside a collapsed sidebar or becomes trapped in `.lm-mod-hidden`,
 *   focus moves gracefully to the active notebook (or `activateRestoredMainWidget`
 *   / right-rail Agent tab / ribbon toggle) so focus is never trapped in hidden DOM.
 */
export function collapseSidebarsForNarrowViewport<
  T extends INarrowMainWidget = INarrowMainWidget
>(options: INarrowCollapseOptions<T>): boolean {
  const { shell, tracker, panelNode, panelId, onPanelCollapsed } = options;
  if (shell.isDisposed) {
    return false;
  }

  const doc =
    options.document === undefined ? defaultDocument() : options.document;
  const win = options.window === undefined ? defaultWindow() : options.window;

  const activeBefore = doc?.activeElement ?? null;
  const wasInSidebar = isInsideCollapsedSidebar(activeBefore, panelNode);
  const wasHidden = isInsideHidden(activeBefore);

  shell.collapseLeft?.();
  shell.collapseRight?.();
  onPanelCollapsed?.();

  if (!doc) {
    return true;
  }

  const activeAfter = doc.activeElement ?? null;
  const isNowTrapped =
    isInsideCollapsedSidebar(activeAfter, panelNode) ||
    isInsideHidden(activeAfter);
  const isNowRoot = isAtDocumentRoot(activeAfter, doc);

  if (!isNowTrapped && !((wasInSidebar || wasHidden) && isNowRoot)) {
    if (isNowRoot && !shell.currentWidget) {
      activateRestoredMainWidget(shell, tracker, doc);
    }
    return true;
  }

  // Priority 1: Active visible notebook widget.
  const current = tracker?.currentWidget ?? null;
  if (
    current &&
    !current.isDisposed &&
    current.isAttached &&
    current.isVisible
  ) {
    shell.activateById(current.id);
    if (isFocusSettled(doc, panelNode)) {
      return true;
    }
    const candidates = [
      current.content?.activeCell?.node,
      current.content?.node,
      current.node
    ];
    for (const candidate of candidates) {
      if (isVisibleFocusableTarget(candidate, panelNode, win)) {
        candidate.focus!({ preventScroll: true });
        if (isFocusSettled(doc, panelNode)) {
          return true;
        }
      }
    }
  }

  // Priority 2: Restored main-area widget (e.g. Launcher or non-notebook document).
  const restoredActivated = activateRestoredMainWidget(shell, tracker, doc);
  if (!restoredActivated && isNowTrapped && !shell.currentWidget) {
    const mainTarget = selectRestoredMainWidget(shell, tracker);
    if (mainTarget && mainTarget.id) {
      shell.activateById(mainTarget.id);
      if (isVisibleFocusableTarget(mainTarget.node, panelNode, win)) {
        mainTarget.node.focus!({ preventScroll: true });
      }
    }
  }
  if (isFocusSettled(doc, panelNode)) {
    return true;
  }

  // Priority 3: Visible right-rail Agent tab toggle.
  if (panelId && typeof doc.querySelector === 'function') {
    const rightAgentTab = doc.querySelector(
      `.jp-SideBar.jp-mod-right .lm-TabBar-tab[data-id="${panelId}"]`
    );
    if (isVisibleFocusableTarget(rightAgentTab, panelNode, win)) {
      rightAgentTab.focus!({ preventScroll: true });
      if (isFocusSettled(doc, panelNode)) {
        return true;
      }
    }
  }

  // Priority 4: Visible walkthrough ribbon Agent panel button.
  if (typeof doc.querySelector === 'function') {
    const ribbonPanelBtn = doc.querySelector('.jp-webmcp-ribbon-panel');
    if (isVisibleFocusableTarget(ribbonPanelBtn, panelNode, win)) {
      ribbonPanelBtn.focus!({ preventScroll: true });
      if (isFocusSettled(doc, panelNode)) {
        return true;
      }
    }
  }

  // Final guard: never leave focus trapped inside a collapsed/hidden sidebar node.
  const remaining = doc.activeElement;
  if (
    remaining &&
    (isInsideCollapsedSidebar(remaining, panelNode) ||
      isInsideHidden(remaining)) &&
    typeof remaining.blur === 'function'
  ) {
    remaining.blur();
  }

  return true;
}
