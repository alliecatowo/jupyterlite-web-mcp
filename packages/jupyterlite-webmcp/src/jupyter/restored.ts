/**
 * Pure helpers for restoring main-area shell activation after layout restore
 * or compact-viewport sidebar collapse without stealing user focus or
 * hijacking hidden/background tabs.
 */

/** Minimal Lumino widget surface inspected when restoring main-area focus. */
export interface IRestoredWidget {
  readonly id: string;
  readonly isDisposed: boolean;
  readonly isAttached: boolean;
  readonly isVisible: boolean;
  readonly context?: unknown;
}

/** Minimal shell surface required to inspect and activate main-area widgets. */
export interface IRestoredShell<T extends IRestoredWidget = IRestoredWidget> {
  readonly isDisposed: boolean;
  readonly currentWidget: T | null;
  widgets(area?: string): Iterable<T>;
  activateById(id: string): void;
}

/** Minimal tracker surface used to disambiguate multiple visible main widgets. */
export interface IRestoredTracker<T extends IRestoredWidget = IRestoredWidget> {
  readonly currentWidget: T | null;
}

/** Minimal DOM element surface used to inspect whether focus is hidden. */
export interface IFocusElement {
  closest?(selector: string): unknown;
}

/** Minimal DOM document surface inspected by {@link isFocusUnclaimed}. */
export interface IFocusDocument {
  readonly activeElement: IFocusElement | null | undefined;
  readonly body: IFocusElement | null | undefined;
  readonly documentElement: IFocusElement | null | undefined;
}

/**
 * Select the single unambiguous visible widget in the shell's `'main'` area
 * when the shell has no active `currentWidget`.
 *
 * Returns `null` if:
 * - the shell is disposed or already has a `currentWidget`,
 * - no attached, visible, non-disposed widget exists in `'main'`, or
 * - multiple widgets are visible in `'main'` (e.g. split panes) and none of
 *   them matches `tracker.currentWidget`.
 */
export function selectRestoredMainWidget<T extends IRestoredWidget>(
  shell: Pick<IRestoredShell<T>, 'currentWidget' | 'widgets'> & {
    readonly isDisposed?: boolean;
  },
  tracker?: IRestoredTracker<T> | null
): T | null {
  if (shell.isDisposed || shell.currentWidget) {
    return null;
  }

  const visibleMain: T[] = [];
  for (const widget of shell.widgets('main')) {
    if (widget && !widget.isDisposed && widget.isAttached && widget.isVisible) {
      visibleMain.push(widget);
    }
  }

  if (visibleMain.length === 0) {
    return null;
  }

  const tracked = tracker?.currentWidget ?? null;
  if (tracked && !tracked.isDisposed && visibleMain.includes(tracked)) {
    return tracked;
  }

  return visibleMain.length === 1 ? visibleMain[0] : null;
}

/**
 * Return `true` only when DOM focus is unclaimed (no active element, document
 * root/body, or an element trapped inside a collapsed `.lm-mod-hidden` panel).
 *
 * Returns `false` whenever any visible interactive control, cell, editor,
 * menu, button, or proposal banner currently holds focus.
 */
export function isFocusUnclaimed(doc?: IFocusDocument | null): boolean {
  const targetDoc =
    doc === undefined
      ? typeof document !== 'undefined'
        ? document
        : null
      : doc;
  if (!targetDoc) {
    return true;
  }

  const active = targetDoc.activeElement;
  if (!active) {
    return true;
  }

  if (active === targetDoc.body || active === targetDoc.documentElement) {
    return true;
  }

  if (typeof active.closest === 'function') {
    return Boolean(active.closest('.lm-mod-hidden'));
  }

  return false;
}

/**
 * Activate the restored main-area widget via `shell.activateById` when the
 * shell has no `currentWidget`, DOM focus is unclaimed, and a single
 * unambiguous visible target exists in `'main'`.
 */
export function activateRestoredMainWidget<T extends IRestoredWidget>(
  shell: IRestoredShell<T>,
  tracker?: IRestoredTracker<T> | null,
  doc?: IFocusDocument | null
): boolean {
  if (shell.isDisposed || shell.currentWidget || !isFocusUnclaimed(doc)) {
    return false;
  }

  const target = selectRestoredMainWidget(shell, tracker);
  if (!target || !target.id) {
    return false;
  }

  shell.activateById(target.id);
  return true;
}

/**
 * Return `true` when the workspace already holds a restored document or
 * non-launcher content widget in `'main'` (or in `tracker.currentWidget`),
 * including hidden background tabs.
 *
 * Returns `false` when `shell.isDisposed` is `true`, or when `'main'` is
 * empty or contains only `launcher-*` widgets without a non-null `context`.
 */
export function hasRestoredMainDocument<T extends IRestoredWidget>(
  shell: Pick<IRestoredShell<T>, 'widgets'> & {
    readonly isDisposed?: boolean;
  },
  tracker?: IRestoredTracker<T> | null
): boolean {
  if (shell.isDisposed) {
    return false;
  }

  const tracked = tracker?.currentWidget ?? null;
  if (tracked && !tracked.isDisposed) {
    return true;
  }

  for (const widget of shell.widgets('main')) {
    if (!widget || widget.isDisposed || !widget.isAttached) {
      continue;
    }
    const hasContext = widget.context !== null && widget.context !== undefined;
    const isLauncher =
      typeof widget.id === 'string' && widget.id.startsWith('launcher-');
    if (hasContext || !isLauncher) {
      return true;
    }
  }

  return false;
}
