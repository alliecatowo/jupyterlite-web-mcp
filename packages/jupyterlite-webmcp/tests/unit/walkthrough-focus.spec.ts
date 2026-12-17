/**
 * Synchronous focus restoration tests for `WalkthroughController` +
 * `ProposalMarkers` wired in the production connection order (`src/index.ts`):
 * - Accept & Deny from a walkthrough banner focus the next primary ribbon action
 *   synchronously without dropping focus to `document.body`.
 * - Falls back in priority order: ribbon primary -> `.jp-webmcp-walkthrough-primary`
 *   -> `.jp-webmcp-ribbon-show`.
 * - External aborts while the user is editing another cell never steal focus.
 */
import { Signal } from '@lumino/signaling';

const mockState: {
  revealedWidget: any;
  abortController: AbortController | null;
} = {
  revealedWidget: null,
  abortController: null
};

jest.mock('@jupyterlab/cells', () => ({ CodeCell: class {} }));
jest.mock('@jupyterlab/notebook', () => ({ NotebookPanel: class {} }));
jest.mock('../../src/jupyter/focus', () => ({
  revealCell: jest.fn(async () => mockState.revealedWidget)
}));
jest.mock('../../src/propose/tools', () => ({
  proposeUpdateCell: jest.fn(async (_env: any, store: any, args: any) => {
    const { decision } = store.propose(
      { notebookPath: args.notebookPath, cellId: args.cellId },
      {
        before: 'conversion_rate = converted / visitors',
        after: args.source,
        expectedSourceHash: args.expectedSourceHash,
        tool: 'jupyter_update_cell',
        origin: args.origin,
        summary: args.summary
      },
      mockState.abortController?.signal
    );
    const resolved = await decision;
    if (resolved.status === 'denied') {
      return { status: 'denied', reason: resolved.reason };
    }
    return { status: 'accepted' };
  })
}));

import { ProposalMarkers } from '../../src/propose/markers';
import { ProposeStore } from '../../src/propose/store';
import { WalkthroughController } from '../../src/walkthrough/controller';
import { SAMPLE_NOTEBOOK_PATH } from '../../src/walkthrough/spec';
import { FakeCell, FakePanel, FakeTracker, flush } from './fake-notebooks';

function findClosestEl(start: FakeEl, selector: string): FakeEl | null {
  const parts = selector.split(',').map(s => s.trim());
  for (let cur: FakeEl | null = start; cur; cur = cur.parentElement) {
    for (const part of parts) {
      if (part === '[hidden]' && cur.hidden) {
        return cur;
      }
      if (part.startsWith('.')) {
        const cls = part.slice(1);
        if (cur.className.split(' ').includes(cls)) {
          return cur;
        }
      }
    }
  }
  return null;
}

class FakeEl {
  constructor(readonly tagName: string) {}
  className = '';
  textContent = '';
  value = '';
  type = '';
  placeholder = '';
  maxLength = -1;
  tabIndex = 0;
  hidden = false;
  isConnected = true;
  display = 'block';
  visibility = 'visible';
  rectCount = 1;
  onclick: (() => void) | null = null;
  children: FakeEl[] = [];
  parentElement: FakeEl | null = null;
  private _listeners = new Map<string, Array<(event: any) => void>>();

  setAttribute(): void {
    // Not asserted here.
  }
  addEventListener(type: string, fn: (event: any) => void): void {
    const list = this._listeners.get(type) ?? [];
    list.push(fn);
    this._listeners.set(type, list);
  }
  appendChild(child: FakeEl): FakeEl {
    child.remove();
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  remove(): void {
    const doc = (globalThis as any).document;
    if (doc?.activeElement && this.contains(doc.activeElement)) {
      doc.activeElement = doc.body ?? null;
    }
    if (this.parentElement) {
      const idx = this.parentElement.children.indexOf(this);
      if (idx !== -1) {
        this.parentElement.children.splice(idx, 1);
      }
      this.parentElement = null;
    }
  }
  insertAdjacentElement(position: string, el: FakeEl): FakeEl {
    if (position !== 'afterend' || !this.parentElement) {
      throw new Error(`unsupported insertAdjacentElement(${position})`);
    }
    el.remove();
    const siblings = this.parentElement.children;
    siblings.splice(siblings.indexOf(this) + 1, 0, el);
    el.parentElement = this.parentElement;
    return el;
  }
  get nextElementSibling(): FakeEl | null {
    const siblings = this.parentElement?.children ?? [];
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
  contains(node: FakeEl | null): boolean {
    for (let cur = node; cur; cur = cur.parentElement) {
      if (cur === this) {
        return true;
      }
    }
    return false;
  }
  closest(selector: string): FakeEl | null {
    return findClosestEl(this, selector);
  }
  getClientRects(): unknown[] {
    return this.rectCount > 0 ? [{}] : [];
  }
  focus(): void {
    (globalThis as any).document.activeElement = this;
  }
  click(): void {
    this.onclick?.();
  }
  querySelector(selector: string): FakeEl | null {
    if (selector.includes(' ')) {
      const parts = selector.split(' ').filter(Boolean);
      if (parts[0] === ':scope' && parts[1] === '>') {
        const cls = parts[2].replace(/^\./, '');
        return (
          this.children.find(c => c.className.split(' ').includes(cls)) ?? null
        );
      }
      const ancestor = this.querySelector(parts[0]);
      return ancestor ? ancestor.querySelector(parts.slice(1).join(' ')) : null;
    }
    const cls = selector.replace(/^\./, '');
    for (const child of this.children) {
      if (child.className.split(' ').includes(cls)) {
        return child;
      }
      const deeper = child.querySelector(selector);
      if (deeper) {
        return deeper;
      }
    }
    return null;
  }
}

class FakeWalkthroughPanel extends FakePanel {
  constructor(path: string, cells: FakeCell[]) {
    super(path, cells);
    const cellWidgets = cells.map(model => {
      const node = new FakeEl('div');
      node.className = 'jp-Cell';
      const input = new FakeEl('div');
      input.className = 'jp-Cell-inputWrapper';
      node.appendChild(input);
      this.node.appendChild(node);
      return { model, node, isDisposed: false };
    });
    this.content = {
      widgets: cellWidgets,
      activeCell: cellWidgets[0] ?? null
    };
    (this.context as any).isReady = true;
    (this.context.model as any).contentChanged = new Signal<unknown, void>({});
  }
  readonly node = new FakeEl('div');
  content: {
    widgets: Array<{ model: FakeCell; node: FakeEl; isDisposed: boolean }>;
    activeCell: { model: FakeCell; node: FakeEl; isDisposed: boolean } | null;
  };
}

class FakeNotebookTracker extends FakeTracker {
  readonly currentChanged = new Signal<FakeNotebookTracker, unknown>(this);
  currentWidget: FakeWalkthroughPanel | null = null;
}

describe('WalkthroughController synchronous focus restoration', () => {
  let savedDocument: unknown;
  let savedWindow: unknown;
  let body: FakeEl;

  beforeEach(() => {
    savedDocument = (globalThis as any).document;
    savedWindow = (globalThis as any).window;
    body = new FakeEl('body');
    (globalThis as any).document = {
      body,
      documentElement: body,
      activeElement: body,
      createElement: (tag: string) => new FakeEl(tag),
      querySelector: (selector: string) => body.querySelector(selector)
    };
    (globalThis as any).window = {
      getComputedStyle: (el: FakeEl) => ({
        display: el.display,
        visibility: el.visibility
      }),
      setTimeout,
      clearTimeout
    };
  });

  afterEach(() => {
    (globalThis as any).document = savedDocument;
    (globalThis as any).window = savedWindow;
    mockState.revealedWidget = null;
    mockState.abortController = null;
  });

  function setupHarness() {
    const cell = new FakeCell(
      'conversion-rate',
      'conversion_rate = converted / visitors'
    );
    (cell as any).type = 'code';
    const panel = new FakeWalkthroughPanel(SAMPLE_NOTEBOOK_PATH, [cell]);
    body.appendChild(panel.node);

    // Ribbon controls inside panel.node.
    const ribbonActions = new FakeEl('div');
    ribbonActions.className = 'jp-webmcp-ribbon-actions';
    const ribbonPrimary = new FakeEl('button');
    ribbonPrimary.className = 'jp-webmcp-btn jp-webmcp-btn-primary';
    ribbonActions.appendChild(ribbonPrimary);
    panel.node.appendChild(ribbonActions);

    const ribbonShow = new FakeEl('button');
    ribbonShow.className = 'jp-webmcp-btn jp-webmcp-ribbon-show';
    ribbonShow.hidden = true;
    panel.node.appendChild(ribbonShow);

    // Sidebar walkthrough primary button outside panel.node.
    const sidebarCard = new FakeEl('div');
    const sidebarPrimary = new FakeEl('button');
    sidebarPrimary.className = 'jp-webmcp-walkthrough-primary';
    sidebarCard.appendChild(sidebarPrimary);
    body.appendChild(sidebarCard);

    mockState.revealedWidget = panel.content.widgets[0];

    const tracker = new FakeNotebookTracker();
    tracker.open(panel);
    tracker.currentWidget = panel;

    const propose = new ProposeStore();
    // Wire in the exact production order from `src/index.ts`:
    // WalkthroughController connects BEFORE ProposalMarkers.
    const walkthrough = new WalkthroughController({
      env: {
        app: {
          commands: { execute: jest.fn() },
          shell: { activateById: jest.fn() }
        },
        docManager: {},
        tracker,
        fileBrowser: null
      } as any,
      propose,
      startedFromLanding: true
    });
    const markers = new ProposalMarkers(tracker as any, propose);

    return {
      panel,
      propose,
      walkthrough,
      markers,
      ribbonActions,
      ribbonPrimary,
      ribbonShow,
      sidebarCard,
      sidebarPrimary
    };
  }

  it('synchronously restores focus to the ribbon primary action on Accept without dropping to document.body', async () => {
    const { panel, walkthrough, markers, ribbonPrimary } = setupHarness();

    const staging = walkthrough.stageExampleProposal();
    await flush();

    const banner = panel.node.querySelector('.jp-webmcp-proposal-example')!;
    expect(banner).not.toBeNull();
    const acceptBtn = banner.querySelector('.jp-webmcp-proposal-accept')!;
    acceptBtn.focus();
    expect((globalThis as any).document.activeElement).toBe(acceptBtn);

    // Synchronous check immediately after click (before awaiting microtasks or rAF).
    acceptBtn.click();
    expect((globalThis as any).document.activeElement).toBe(ribbonPrimary);
    expect((globalThis as any).document.activeElement).not.toBe(body);

    await staging;
    expect(walkthrough.state.phase).toBe('accepted');
    expect((globalThis as any).document.activeElement).toBe(ribbonPrimary);

    markers.dispose();
    walkthrough.dispose();
  });

  it('synchronously restores focus to the ribbon primary action on Deny without dropping to document.body', async () => {
    const { panel, walkthrough, markers, ribbonPrimary } = setupHarness();

    const staging = walkthrough.stageExampleProposal();
    await flush();

    const banner = panel.node.querySelector('.jp-webmcp-proposal-example')!;
    const denyBtn = banner.querySelector('.jp-webmcp-proposal-deny')!;
    denyBtn.focus();

    denyBtn.click();
    expect((globalThis as any).document.activeElement).toBe(ribbonPrimary);

    await staging;
    expect(walkthrough.state.phase).toBe('denied');
    expect((globalThis as any).document.activeElement).toBe(ribbonPrimary);

    markers.dispose();
    walkthrough.dispose();
  });

  it('falls back to visible sidebar walkthrough primary or ribbon-show when ribbon primary is hidden', async () => {
    const {
      panel,
      walkthrough,
      markers,
      ribbonActions,
      ribbonShow,
      sidebarCard,
      sidebarPrimary
    } = setupHarness();

    // Hide ribbon primary inside `.lm-mod-hidden` -> should focus visible sidebar primary.
    ribbonActions.className += ' lm-mod-hidden';
    const first = walkthrough.stageExampleProposal();
    await flush();

    const banner1 = panel.node.querySelector('.jp-webmcp-proposal-example')!;
    const deny1 = banner1.querySelector('.jp-webmcp-proposal-deny')!;
    deny1.focus();
    deny1.click();
    expect((globalThis as any).document.activeElement).toBe(sidebarPrimary);
    await first;

    // Hide sidebar primary too and expose ribbon-show -> should focus ribbon-show.
    sidebarCard.className = 'lm-mod-hidden';
    ribbonShow.hidden = false;
    const second = walkthrough.stageExampleProposal();
    await flush();

    const banner2 = panel.node.querySelector('.jp-webmcp-proposal-example')!;
    const deny2 = banner2.querySelector('.jp-webmcp-proposal-deny')!;
    deny2.focus();
    deny2.click();
    expect((globalThis as any).document.activeElement).toBe(ribbonShow);
    await second;

    markers.dispose();
    walkthrough.dispose();
  });

  it('never steals focus from a live cell editor on an external proposal abort', async () => {
    const { panel, walkthrough, markers } = setupHarness();
    const ac = new AbortController();
    mockState.abortController = ac;

    const staging = walkthrough.stageExampleProposal();
    await flush();

    const liveEditor = new FakeEl('div');
    liveEditor.className = 'cm-content';
    panel.node.appendChild(liveEditor);
    liveEditor.focus();
    expect((globalThis as any).document.activeElement).toBe(liveEditor);

    ac.abort();
    expect((globalThis as any).document.activeElement).toBe(liveEditor);

    await staging;
    expect((globalThis as any).document.activeElement).toBe(liveEditor);

    markers.dispose();
    walkthrough.dispose();
  });
});
