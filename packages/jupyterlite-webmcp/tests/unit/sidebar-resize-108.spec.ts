/**
 * Unit tests for GitHub Issue #108 ("Open Agent panel crowds out the notebook
 * after narrowing the viewport"):
 * - Crossing from wide (> 768px) -> narrow (<= 768px) collapses left and right
 *   sidebars once (via `matchMedia('(max-width: 768px)')` and `resize` fallback),
 *   without re-collapsing repeatedly if the user intentionally re-opens the panel
 *   while already narrow.
 * - Focus inside a collapsed sidebar (#jp-right-stack / panel / #jp-left-stack)
 *   is moved cleanly to a visible non-hidden control (active notebook, restored
 *   main widget, or right-rail Agent tab) and never trapped in `.lm-mod-hidden`,
 *   while focus already in the notebook is preserved undisturbed.
 * - Pending proposal state, walkthrough state, and active panel tab remain intact
 *   across collapse and reopen.
 * - Re-opening the panel at narrow widths collapses the left sidebar, moves focus
 *   into the panel, and pressing Escape at <= 768px collapses and restores focus.
 * - Cleanup removes `matchMedia` and `resize` listeners on `app.shell.disposed`.
 */
import { Signal } from '@lumino/signaling';

jest.mock('@jupyterlab/cells', () => ({ CodeCell: class {} }));
jest.mock('@jupyterlab/notebook', () => ({ NotebookPanel: class {} }));
jest.mock('@jupyterlab/apputils', () => ({
  InputDialog: { getText: jest.fn() }
}));
jest.mock('../../src/jupyter/focus', () => ({
  revealCell: jest.fn().mockResolvedValue(null)
}));
jest.mock('@jupyterlab/ui-components', () => {
  class FakeLabIcon {
    constructor(readonly options: unknown) {}
  }
  class FakeReactWidget {
    constructor() {
      this.node = (globalThis as any).document.createElement('div');
      this.title = { caption: '', label: '', icon: null };
    }
    id = '';
    node: any;
    title: { caption: string; label: string; icon: unknown };
    parent: { fit: () => void } | null = null;
    isDisposed = false;
    isAttached = true;
    isVisible = true;
    isHidden = false;
    addClass(cls: string): void {
      this.node.className = this.node.className
        ? `${this.node.className} ${cls}`
        : cls;
    }
    update(): void {
      // No-op in unit test harness.
    }
    onBeforeShow(_msg: unknown): void {
      // Base hook.
    }
    onActivateRequest(_msg: unknown): void {
      // Base hook.
    }
    dispose(): void {
      this.isDisposed = true;
    }
  }
  return { LabIcon: FakeLabIcon, ReactWidget: FakeReactWidget };
});

import {
  collapseSidebarsForNarrowViewport,
  isCompactViewport,
  isNarrowViewport,
  NARROW_VIEWPORT_QUERY,
  observeNarrowViewport
} from '../../src/jupyter/viewport';
import { ProposeStore } from '../../src/propose/store';
import { WebMcpPanel } from '../../src/ui/panel';
import { WalkthroughController } from '../../src/walkthrough/controller';
import { SAMPLE_NOTEBOOK_PATH } from '../../src/walkthrough/spec';
import { FakeCell, FakePanel, FakeTracker } from './fake-notebooks';

function matchesSimpleSelector(node: FakeDomNode, part: string): boolean {
  if (part === '[hidden]') {
    return node.hidden;
  }
  if (part.startsWith('#')) {
    return node.id === part.slice(1);
  }
  if (part.startsWith('.')) {
    return node.className.split(' ').filter(Boolean).includes(part.slice(1));
  }
  return node.tagName.toLowerCase() === part.toLowerCase();
}

function findClosest(start: FakeDomNode, selector: string): FakeDomNode | null {
  const parts = selector.split(',').map(s => s.trim());
  for (let cur: FakeDomNode | null = start; cur; cur = cur.parentElement) {
    for (const part of parts) {
      if (matchesSimpleSelector(cur, part)) {
        return cur;
      }
    }
  }
  return null;
}

class FakeDomNode {
  constructor(readonly tagName: string) {}
  id = '';
  className = '';
  tabIndex = 0;
  hidden = false;
  isConnected = true;
  dataset: Record<string, string> = {};
  children: FakeDomNode[] = [];
  parentElement: FakeDomNode | null = null;
  display = 'block';
  visibility = 'visible';
  rectCount = 1;
  private _listeners = new Map<string, Set<(event: any) => void>>();

  appendChild(child: FakeDomNode): FakeDomNode {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  getAttribute(name: string): string | null {
    if (name === 'data-id') {
      return this.dataset.id ?? null;
    }
    return null;
  }

  addEventListener(type: string, fn: (event: any) => void): void {
    let set = this._listeners.get(type);
    if (!set) {
      set = new Set();
      this._listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: (event: any) => void): void {
    this._listeners.get(type)?.delete(fn);
  }

  listenerCount(type: string): number {
    return this._listeners.get(type)?.size ?? 0;
  }

  dispatchKeyDown(
    key: string,
    extras: Partial<{
      defaultPrevented: boolean;
      altKey: boolean;
      ctrlKey: boolean;
      metaKey: boolean;
      shiftKey: boolean;
    }> = {}
  ): { defaultPrevented: boolean; stopped: boolean } {
    const event = {
      key,
      defaultPrevented: extras.defaultPrevented ?? false,
      altKey: extras.altKey ?? false,
      ctrlKey: extras.ctrlKey ?? false,
      metaKey: extras.metaKey ?? false,
      shiftKey: extras.shiftKey ?? false,
      stopped: false,
      preventDefault() {
        event.defaultPrevented = true;
      },
      stopPropagation() {
        event.stopped = true;
      }
    };
    for (const fn of Array.from(this._listeners.get('keydown') ?? [])) {
      fn(event);
    }
    return { defaultPrevented: event.defaultPrevented, stopped: event.stopped };
  }

  contains(target: FakeDomNode | null): boolean {
    for (let cur = target; cur; cur = cur.parentElement) {
      if (cur === this) {
        return true;
      }
    }
    return false;
  }

  closest(selector: string): FakeDomNode | null {
    return findClosest(this, selector);
  }

  getClientRects(): unknown[] {
    return this.rectCount > 0 ? [{}] : [];
  }

  focus(): void {
    (globalThis as any).document.activeElement = this;
  }

  blur(): void {
    const doc = (globalThis as any).document;
    if (doc?.activeElement === this) {
      doc.activeElement = doc.body ?? null;
    }
  }

  querySelector(selector: string): FakeDomNode | null {
    const all = this._descendants();
    if (selector.startsWith('#')) {
      const id = selector.slice(1);
      return all.find(n => n.id === id) ?? null;
    }
    const attrMatch = selector.match(
      /^\.jp-SideBar\.jp-mod-right \.lm-TabBar-tab\[data-id="(.+)"\]$/
    );
    if (attrMatch) {
      const dataId = attrMatch[1];
      return (
        all.find(
          n =>
            n.className.split(' ').includes('lm-TabBar-tab') &&
            n.dataset.id === dataId &&
            Boolean(n.closest('.jp-SideBar')) &&
            Boolean(n.closest('.jp-mod-right'))
        ) ?? null
      );
    }
    const cls = selector.replace(/^\./, '');
    return all.find(n => n.className.split(' ').includes(cls)) ?? null;
  }

  private _descendants(): FakeDomNode[] {
    const result: FakeDomNode[] = [];
    const visit = (n: FakeDomNode): void => {
      for (const child of n.children) {
        result.push(child);
        visit(child);
      }
    };
    visit(this);
    return result;
  }
}

function createFakeViewportWindow(
  initialWidth: number,
  options: { matchMediaMode?: 'modern' | 'legacy' | 'none' } = {}
) {
  const mode = options.matchMediaMode ?? 'modern';
  let innerWidth = initialWidth;
  const resizeListeners = new Set<() => void>();
  const mediaListeners = new Set<(event: { matches: boolean }) => void>();
  const queriedStrings: string[] = [];

  const mql = {
    get matches(): boolean {
      return innerWidth <= 768;
    },
    addEventListener:
      mode === 'modern'
        ? jest.fn((type: string, fn: (event: { matches: boolean }) => void) => {
            if (type === 'change') {
              mediaListeners.add(fn);
            }
          })
        : undefined,
    removeEventListener:
      mode === 'modern'
        ? jest.fn((type: string, fn: (event: { matches: boolean }) => void) => {
            if (type === 'change') {
              mediaListeners.delete(fn);
            }
          })
        : undefined,
    addListener:
      mode === 'legacy'
        ? jest.fn((fn: (event: { matches: boolean }) => void) => {
            mediaListeners.add(fn);
          })
        : undefined,
    removeListener:
      mode === 'legacy'
        ? jest.fn((fn: (event: { matches: boolean }) => void) => {
            mediaListeners.delete(fn);
          })
        : undefined
  };

  const win = {
    get innerWidth(): number {
      return innerWidth;
    },
    matchMedia:
      mode === 'none'
        ? undefined
        : jest.fn((query: string) => {
            queriedStrings.push(query);
            return mql;
          }),
    addEventListener: jest.fn((type: string, fn: () => void) => {
      if (type === 'resize') {
        resizeListeners.add(fn);
      }
    }),
    removeEventListener: jest.fn((type: string, fn: () => void) => {
      if (type === 'resize') {
        resizeListeners.delete(fn);
      }
    }),
    getComputedStyle: (el: FakeDomNode) => ({
      display: el.display,
      visibility: el.visibility
    }),
    setTimeout,
    clearTimeout
  };

  function resizeTo(
    nextWidth: number,
    emit: { media?: boolean; resize?: boolean } = { media: true, resize: true }
  ): void {
    const prevMatches = innerWidth <= 768;
    innerWidth = nextWidth;
    const nextMatches = innerWidth <= 768;
    if (
      emit.media !== false &&
      mode !== 'none' &&
      prevMatches !== nextMatches
    ) {
      for (const fn of Array.from(mediaListeners)) {
        fn({ matches: nextMatches });
      }
    }
    if (emit.resize !== false) {
      for (const fn of Array.from(resizeListeners)) {
        fn();
      }
    }
  }

  return {
    win,
    mql,
    queriedStrings,
    resizeTo,
    mediaListenerCount: () => mediaListeners.size,
    resizeListenerCount: () => resizeListeners.size
  };
}

describe('observeNarrowViewport (#108 viewport breakpoint transitions)', () => {
  it('collapses sidebars once on 1280px -> 390px crossing via matchMedia and does not re-collapse on subsequent narrow resizes', () => {
    const { win, queriedStrings, resizeTo } = createFakeViewportWindow(1280, {
      matchMediaMode: 'modern'
    });
    const collapseLeft = jest.fn();
    const collapseRight = jest.fn();
    const onResize = jest.fn();

    const observer = observeNarrowViewport({
      window: win,
      onEnterNarrow: () => {
        collapseLeft();
        collapseRight();
      },
      onResize
    });

    expect(queriedStrings).toEqual([NARROW_VIEWPORT_QUERY]);
    expect(observer.isNarrow).toBe(false);
    expect(isNarrowViewport(win)).toBe(false);
    expect(isCompactViewport(win)).toBe(false);

    // Crossing from 1280px -> 390px emits both matchMedia change and window resize,
    // yet must only trigger collapse ONCE.
    resizeTo(390, { media: true, resize: true });
    expect(observer.isNarrow).toBe(true);
    expect(isNarrowViewport(win)).toBe(true);
    expect(isCompactViewport(win)).toBe(true);
    expect(collapseLeft).toHaveBeenCalledTimes(1);
    expect(collapseRight).toHaveBeenCalledTimes(1);

    // User intentionally re-opens the Agent panel at 390px; subsequent narrow
    // resize events (e.g. mobile address bar height change or 390px -> 375px)
    // must NOT re-collapse the panel, while still invoking onResize for refit.
    onResize.mockClear();
    resizeTo(390, { media: false, resize: true });
    resizeTo(375, { media: false, resize: true });
    expect(collapseLeft).toHaveBeenCalledTimes(1);
    expect(collapseRight).toHaveBeenCalledTimes(1);
    expect(onResize).toHaveBeenCalledTimes(2);
    expect(onResize).toHaveBeenLastCalledWith(true);

    // Widening back to 1280px updates isNarrow without collapsing; narrowing a
    // second time collapses again.
    resizeTo(1280, { media: true, resize: true });
    expect(observer.isNarrow).toBe(false);
    expect(collapseLeft).toHaveBeenCalledTimes(1);
    expect(collapseRight).toHaveBeenCalledTimes(1);

    resizeTo(768, { media: true, resize: true });
    expect(observer.isNarrow).toBe(true);
    expect(collapseLeft).toHaveBeenCalledTimes(2);
    expect(collapseRight).toHaveBeenCalledTimes(2);

    observer.dispose();
  });

  it('falls back cleanly to window resize when matchMedia is unavailable and respects fresh narrow loads', () => {
    const wide = createFakeViewportWindow(1280, { matchMediaMode: 'none' });
    const onEnterWide = jest.fn();
    const wideObs = observeNarrowViewport({
      window: wide.win,
      onEnterNarrow: onEnterWide
    });

    wide.resizeTo(800);
    expect(onEnterWide).not.toHaveBeenCalled();
    expect(isNarrowViewport(wide.win)).toBe(false);
    expect(isCompactViewport(wide.win)).toBe(true);

    wide.resizeTo(390);
    expect(onEnterWide).toHaveBeenCalledTimes(1);
    expect(wideObs.isNarrow).toBe(true);

    // Still narrow -> does not re-fire.
    wide.resizeTo(360);
    expect(onEnterWide).toHaveBeenCalledTimes(1);
    wideObs.dispose();

    // Fresh narrow load at 390px initializes narrow so opening the panel later
    // and receiving a resize event never collapses it unexpectedly.
    const freshNarrow = createFakeViewportWindow(390, {
      matchMediaMode: 'modern'
    });
    const onEnterFresh = jest.fn();
    const freshObs = observeNarrowViewport({
      window: freshNarrow.win,
      onEnterNarrow: onEnterFresh
    });
    expect(freshObs.isNarrow).toBe(true);
    freshNarrow.resizeTo(390);
    freshNarrow.resizeTo(320);
    expect(onEnterFresh).not.toHaveBeenCalled();
    freshObs.dispose();
  });

  it('removes both matchMedia (modern & legacy) and resize listeners on shell disposal', () => {
    const shellDisposed = new Signal<unknown, void>({});

    const modern = createFakeViewportWindow(1280, { matchMediaMode: 'modern' });
    const modernEnter = jest.fn();
    const modernObs = observeNarrowViewport({
      window: modern.win,
      onEnterNarrow: modernEnter
    });
    shellDisposed.connect(() => modernObs.dispose());

    const legacy = createFakeViewportWindow(1280, { matchMediaMode: 'legacy' });
    const legacyEnter = jest.fn();
    const legacyObs = observeNarrowViewport({
      window: legacy.win,
      onEnterNarrow: legacyEnter
    });
    shellDisposed.connect(() => legacyObs.dispose());

    expect(modern.mediaListenerCount()).toBe(1);
    expect(modern.resizeListenerCount()).toBe(1);
    expect(legacy.mediaListenerCount()).toBe(1);
    expect(legacy.resizeListenerCount()).toBe(1);

    shellDisposed.emit(undefined);

    expect(modern.mediaListenerCount()).toBe(0);
    expect(modern.resizeListenerCount()).toBe(0);
    expect(modern.mql.removeEventListener).toHaveBeenCalledTimes(1);
    expect(modern.win.removeEventListener).toHaveBeenCalledTimes(1);

    expect(legacy.mediaListenerCount()).toBe(0);
    expect(legacy.resizeListenerCount()).toBe(0);
    expect(legacy.mql.removeListener).toHaveBeenCalledTimes(1);
    expect(legacy.win.removeEventListener).toHaveBeenCalledTimes(1);

    // Post-disposal viewport transitions are completely ignored.
    modern.resizeTo(390);
    legacy.resizeTo(390);
    expect(modernEnter).not.toHaveBeenCalled();
    expect(legacyEnter).not.toHaveBeenCalled();
  });
});

describe('collapseSidebarsForNarrowViewport focus preservation (#108)', () => {
  let savedDocument: unknown;
  let savedWindow: unknown;
  let body: FakeDomNode;

  beforeEach(() => {
    savedDocument = (globalThis as any).document;
    savedWindow = (globalThis as any).window;
    body = new FakeDomNode('body');
    (globalThis as any).document = {
      body,
      documentElement: body,
      activeElement: body,
      createElement: (tag: string) => new FakeDomNode(tag),
      querySelector: (selector: string) => body.querySelector(selector)
    };
    (globalThis as any).window = {
      innerWidth: 1280,
      getComputedStyle: (el: FakeDomNode) => ({
        display: el.display,
        visibility: el.visibility
      })
    };
  });

  afterEach(() => {
    (globalThis as any).document = savedDocument;
    (globalThis as any).window = savedWindow;
  });

  function buildDomFixture(options: { dropFocusToBodyOnHide?: boolean } = {}) {
    const leftArea = new FakeDomNode('div');
    leftArea.className = 'jp-SideArea';
    const leftStack = new FakeDomNode('div');
    leftStack.id = 'jp-left-stack';
    const leftItem = new FakeDomNode('button');
    leftStack.appendChild(leftItem);
    leftArea.appendChild(leftStack);
    body.appendChild(leftArea);

    const rightArea = new FakeDomNode('div');
    rightArea.className = 'jp-SideArea';
    const rightStack = new FakeDomNode('div');
    rightStack.id = 'jp-right-stack';
    const panelNode = new FakeDomNode('div');
    panelNode.id = 'jupyterlite-webmcp-panel';
    panelNode.className = 'jp-webmcp-Panel';
    const panelTabBtn = new FakeDomNode('button');
    panelTabBtn.id = 'jp-webmcp-tab-comments';
    panelNode.appendChild(panelTabBtn);
    rightStack.appendChild(panelNode);
    rightArea.appendChild(rightStack);
    body.appendChild(rightArea);

    const rightRail = new FakeDomNode('div');
    rightRail.className = 'jp-SideBar jp-mod-right';
    const rightAgentTab = new FakeDomNode('li');
    rightAgentTab.className = 'lm-TabBar-tab';
    rightAgentTab.dataset.id = 'jupyterlite-webmcp-panel';
    rightRail.appendChild(rightAgentTab);
    body.appendChild(rightRail);

    const notebookNode = new FakeDomNode('div');
    const notebookContentNode = new FakeDomNode('div');
    const activeCellNode = new FakeDomNode('div');
    activeCellNode.className = 'jp-Cell';
    const proposalAcceptBtn = new FakeDomNode('button');
    proposalAcceptBtn.className = 'jp-webmcp-proposal-accept';
    activeCellNode.appendChild(proposalAcceptBtn);
    notebookContentNode.appendChild(activeCellNode);
    notebookNode.appendChild(notebookContentNode);
    body.appendChild(notebookNode);

    const notebook = {
      id: 'nb-sample',
      isDisposed: false,
      isAttached: true,
      isVisible: true,
      node: notebookNode,
      content: {
        node: notebookContentNode,
        activeCell: { node: activeCellNode }
      }
    };

    const hideNode = (area: FakeDomNode, stack: FakeDomNode) => {
      if (!area.className.includes('lm-mod-hidden')) {
        area.className += ' lm-mod-hidden';
      }
      if (!stack.className.includes('lm-mod-hidden')) {
        stack.className += ' lm-mod-hidden';
      }
      if (
        options.dropFocusToBodyOnHide &&
        area.contains((globalThis as any).document.activeElement)
      ) {
        (globalThis as any).document.activeElement = body;
      }
    };

    const collapseLeft = jest.fn(() => hideNode(leftArea, leftStack));
    const collapseRight = jest.fn(() => hideNode(rightArea, rightStack));
    const activateById = jest.fn();

    const shell = {
      isDisposed: false,
      currentWidget: notebook as any,
      collapseLeft,
      collapseRight,
      activateById,
      widgets: (area?: string) => (area === 'main' ? [notebook] : [])
    };

    return {
      leftItem,
      rightArea,
      rightStack,
      panelNode,
      panelTabBtn,
      rightAgentTab,
      activeCellNode,
      proposalAcceptBtn,
      notebook,
      shell,
      collapseLeft,
      collapseRight,
      activateById
    };
  }

  it('moves focus out of the hidden Agent panel into the active notebook (both when browser drops to body and when trapped in .lm-mod-hidden)', () => {
    // Case A: browser drops activeElement to document.body on display:none.
    const dropCase = buildDomFixture({ dropFocusToBodyOnHide: true });
    dropCase.panelTabBtn.focus();
    expect((globalThis as any).document.activeElement).toBe(
      dropCase.panelTabBtn
    );

    collapseSidebarsForNarrowViewport({
      shell: dropCase.shell,
      tracker: { currentWidget: dropCase.notebook },
      panelNode: dropCase.panelNode,
      panelId: 'jupyterlite-webmcp-panel'
    });

    expect(dropCase.collapseLeft).toHaveBeenCalledTimes(1);
    expect(dropCase.collapseRight).toHaveBeenCalledTimes(1);
    expect(dropCase.activateById).toHaveBeenCalledWith('nb-sample');
    expect((globalThis as any).document.activeElement).toBe(
      dropCase.activeCellNode
    );
    expect(
      (globalThis as any).document.activeElement.closest('.lm-mod-hidden')
    ).toBeNull();

    // Case B: engine leaves activeElement pointing inside .lm-mod-hidden.
    const trappedCase = buildDomFixture({ dropFocusToBodyOnHide: false });
    trappedCase.panelTabBtn.focus();

    collapseSidebarsForNarrowViewport({
      shell: trappedCase.shell,
      tracker: { currentWidget: trappedCase.notebook },
      panelNode: trappedCase.panelNode,
      panelId: 'jupyterlite-webmcp-panel'
    });

    expect(trappedCase.activateById).toHaveBeenCalledWith('nb-sample');
    expect((globalThis as any).document.activeElement).toBe(
      trappedCase.activeCellNode
    );
    expect(
      (globalThis as any).document.activeElement.closest('.lm-mod-hidden')
    ).toBeNull();
  });

  it('restores focus via activateRestoredMainWidget or right-rail Agent tab when no notebook is open', () => {
    const fixture = buildDomFixture({ dropFocusToBodyOnHide: false });
    const launcher = {
      id: 'launcher-1',
      isDisposed: false,
      isAttached: true,
      isVisible: true
    };
    fixture.shell.currentWidget = null;
    fixture.shell.widgets = (area?: string) =>
      area === 'main' ? [launcher as any] : [];

    fixture.panelTabBtn.focus();
    collapseSidebarsForNarrowViewport({
      shell: fixture.shell,
      tracker: { currentWidget: null },
      panelNode: fixture.panelNode,
      panelId: 'jupyterlite-webmcp-panel'
    });

    // Activates restored main widget and also guarantees DOM focus moves out of
    // `.lm-mod-hidden` onto the visible right-rail Agent tab.
    expect(fixture.activateById).toHaveBeenCalledWith('launcher-1');
    expect((globalThis as any).document.activeElement).toBe(
      fixture.rightAgentTab
    );
    expect(
      (globalThis as any).document.activeElement.closest('.lm-mod-hidden')
    ).toBeNull();
  });

  it('preserves notebook / inline proposal focus undisturbed when collapsing sidebars', () => {
    const fixture = buildDomFixture({ dropFocusToBodyOnHide: true });
    fixture.proposalAcceptBtn.focus();

    collapseSidebarsForNarrowViewport({
      shell: fixture.shell,
      tracker: { currentWidget: fixture.notebook },
      panelNode: fixture.panelNode,
      panelId: 'jupyterlite-webmcp-panel'
    });

    expect(fixture.collapseLeft).toHaveBeenCalledTimes(1);
    expect(fixture.collapseRight).toHaveBeenCalledTimes(1);
    expect(fixture.activateById).not.toHaveBeenCalled();
    expect((globalThis as any).document.activeElement).toBe(
      fixture.proposalAcceptBtn
    );
  });

  it('restores focus when focus was inside the left sidebar before narrowing', () => {
    const fixture = buildDomFixture({ dropFocusToBodyOnHide: true });
    fixture.leftItem.focus();

    collapseSidebarsForNarrowViewport({
      shell: fixture.shell,
      tracker: { currentWidget: fixture.notebook },
      panelNode: fixture.panelNode,
      panelId: 'jupyterlite-webmcp-panel'
    });

    expect(fixture.activateById).toHaveBeenCalledWith('nb-sample');
    expect((globalThis as any).document.activeElement).toBe(
      fixture.activeCellNode
    );
  });
});

describe('WebMcpPanel state preservation, compact reopen, and Escape handling (#108)', () => {
  let savedDocument: unknown;
  let savedWindow: unknown;
  let body: FakeDomNode;

  beforeEach(() => {
    savedDocument = (globalThis as any).document;
    savedWindow = (globalThis as any).window;
    body = new FakeDomNode('body');
    (globalThis as any).document = {
      body,
      documentElement: body,
      activeElement: body,
      createElement: (tag: string) => new FakeDomNode(tag),
      querySelector: (selector: string) => body.querySelector(selector)
    };
  });

  afterEach(() => {
    (globalThis as any).document = savedDocument;
    (globalThis as any).window = savedWindow;
  });

  it('preserves active tab, pending proposal, and walkthrough state across 1280px -> 390px collapse and reopen', () => {
    const viewport = createFakeViewportWindow(1280, {
      matchMediaMode: 'modern'
    });
    (globalThis as any).window = viewport.win;

    const cell = new FakeCell(
      'conversion-rate',
      'conversion_rate = converted / visitors'
    );
    (cell as any).type = 'code';
    const nb = new FakePanel(SAMPLE_NOTEBOOK_PATH, [cell]) as any;
    nb.id = 'nb-customer';
    nb.isAttached = true;
    nb.isVisible = true;
    const cellNode = new FakeDomNode('div');
    cellNode.className = 'jp-Cell';
    const nbNode = new FakeDomNode('div');
    nbNode.appendChild(cellNode);
    nb.node = nbNode;
    nb.content = { activeCell: { node: cellNode }, node: nbNode, widgets: [] };
    nb.context.isReady = true;
    nb.context.model.contentChanged = new Signal<unknown, void>({});
    body.appendChild(nbNode);

    const tracker = new FakeTracker() as any;
    tracker.currentChanged = new Signal<unknown, unknown>({});
    tracker.open(nb);
    tracker.currentWidget = nb;

    const propose = new ProposeStore();
    propose.setMode('propose');

    const collapseLeft = jest.fn();
    const collapseRight = jest.fn(() => {
      (panel as any).isVisible = false;
      (panel as any).isHidden = true;
      if (!panel.node.className.includes('lm-mod-hidden')) {
        panel.node.className += ' lm-mod-hidden';
      }
      if (panel.node.contains((globalThis as any).document.activeElement)) {
        (globalThis as any).document.activeElement = body;
      }
    });
    const activateById = jest.fn((id: string) => {
      if (id === panel.id) {
        (panel as any).isVisible = true;
        (panel as any).isHidden = false;
        panel.node.className = panel.node.className
          .replace('lm-mod-hidden', '')
          .trim();
        (panel as any).onBeforeShow({});
        (panel as any).onActivateRequest({});
      }
    });
    const shellDisposed = new Signal<unknown, void>({});
    const shell = {
      isDisposed: false,
      currentWidget: nb,
      disposed: shellDisposed,
      collapseLeft,
      collapseRight,
      activateById,
      widgets: (area?: string) => (area === 'main' ? [nb] : [])
    };

    const walkthrough = new WalkthroughController({
      env: {
        app: { commands: { execute: jest.fn() }, shell },
        docManager: {},
        tracker,
        fileBrowser: null
      } as any,
      propose,
      startedFromLanding: true
    });

    const staged = propose.propose(
      { notebookPath: SAMPLE_NOTEBOOK_PATH, cellId: 'conversion-rate' },
      {
        before: 'conversion_rate = converted / visitors',
        after: 'conversion_rate = converted / eligible_sessions',
        expectedSourceHash: 'hash-1',
        tool: 'jupyter_update_cell',
        origin: 'example',
        summary: 'Use eligible_sessions denominator'
      }
    );

    const noopChanged = { changed: new Signal<unknown, void>({}) };
    const panel = new WebMcpPanel({
      app: { shell, commands: { execute: jest.fn() } } as any,
      tracker,
      store: { ...noopChanged, listThreads: () => [] } as any,
      log: { ...noopChanged, events: [] } as any,
      access: { ...noopChanged, rows: () => [] } as any,
      propose,
      walkthrough
    });
    const fitParent = jest.fn();
    (panel as any).parent = { fit: fitParent };

    const rightStack = new FakeDomNode('div');
    rightStack.id = 'jp-right-stack';
    rightStack.appendChild(panel.node as any);
    body.appendChild(rightStack);

    const commentsTab = new FakeDomNode('button');
    commentsTab.id = 'jp-webmcp-tab-comments';
    const closeBtn = new FakeDomNode('button');
    closeBtn.className = 'jp-webmcp-panelClose';
    (panel.node as any).appendChild(commentsTab);
    (panel.node as any).appendChild(closeBtn);

    const rightRail = new FakeDomNode('div');
    rightRail.className = 'jp-SideBar jp-mod-right';
    const rightAgentTab = new FakeDomNode('li');
    rightAgentTab.className = 'lm-TabBar-tab';
    rightAgentTab.dataset.id = panel.id;
    rightRail.appendChild(rightAgentTab);
    body.appendChild(rightRail);

    // Switch to Comments tab at desktop 1280px and focus it.
    panel.activateTab('comments');
    commentsTab.focus();
    expect(panel.activeTab).toBe('comments');
    expect(propose.pending).toHaveLength(1);
    expect(walkthrough.state.phase).toBe('pending');

    // Wire the exact production observer pattern from `src/index.ts`.
    const observer = observeNarrowViewport({
      window: viewport.win,
      onEnterNarrow: () => {
        collapseSidebarsForNarrowViewport({
          shell,
          tracker,
          panelNode: panel.node as any,
          panelId: panel.id,
          onPanelCollapsed: () => panel.clearReturnFocusTarget()
        });
      },
      onResize: () => {
        if (
          !shell.isDisposed &&
          !panel.isDisposed &&
          panel.isAttached &&
          panel.isVisible
        ) {
          (panel as any).parent?.fit();
        }
      }
    });
    shellDisposed.connect(() => observer.dispose());

    // 1. Live resize 1280px -> 390px collapses sidebars, moves focus to notebook,
    //    and preserves panel instance, active tab, and pending proposal.
    viewport.resizeTo(390);
    expect(collapseLeft).toHaveBeenCalledTimes(1);
    expect(collapseRight).toHaveBeenCalledTimes(1);
    expect(panel.isDisposed).toBe(false);
    expect(panel.activeTab).toBe('comments');
    expect(propose.pending).toHaveLength(1);
    expect(propose.pending[0].id).toBe(staged.proposal.id);
    expect(walkthrough.state.phase).toBe('pending');
    expect((globalThis as any).document.activeElement).toBe(cellNode);

    // 2. Re-open Agent panel from the right-rail Agent tab at 390px:
    //    collapses left sidebar, moves focus into the active Comments tab, and
    //    preserves pending proposal & tab state.
    rightAgentTab.focus();
    activateById(panel.id);
    expect(collapseLeft).toHaveBeenCalledTimes(3); // onBeforeShow + onActivateRequest
    expect(panel.activeTab).toBe('comments');
    expect(propose.pending).toHaveLength(1);
    expect(walkthrough.state.phase).toBe('pending');
    expect((globalThis as any).document.activeElement).toBe(commentsTab);

    // 3. Narrow resize while panel is open triggers parent.fit() without re-collapsing.
    fitParent.mockClear();
    viewport.resizeTo(360);
    expect(collapseRight).toHaveBeenCalledTimes(1);
    expect(fitParent).toHaveBeenCalledTimes(1);

    // 4. Pressing Escape while panel is open at <= 768px collapses it and restores
    //    focus back to the active notebook cell.
    const escNarrow = (panel.node as any).dispatchKeyDown('Escape');
    expect(escNarrow.defaultPrevented).toBe(true);
    expect(escNarrow.stopped).toBe(true);
    expect(collapseRight).toHaveBeenCalledTimes(2);
    expect((globalThis as any).document.activeElement).toBe(cellNode);
    expect(propose.pending).toHaveLength(1);

    // 5. At desktop 1280px, Escape does NOT collapse the docked desktop panel.
    viewport.resizeTo(1280);
    activateById(panel.id);
    commentsTab.focus();
    const escDesktop = (panel.node as any).dispatchKeyDown('Escape');
    expect(escDesktop.defaultPrevented).toBe(false);
    expect(collapseRight).toHaveBeenCalledTimes(2);

    // 6. Disposal cleans up both viewport observer and panel keydown listener.
    expect((panel.node as any).listenerCount('keydown')).toBe(1);
    shellDisposed.emit(undefined);
    panel.dispose();
    walkthrough.dispose();
    propose.deny(staged.proposal.id, 'cleanup');
    expect((panel.node as any).listenerCount('keydown')).toBe(0);
    expect(viewport.mediaListenerCount()).toBe(0);
    expect(viewport.resizeListenerCount()).toBe(0);
  });
});
