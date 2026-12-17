/**
 * Accessibility, keyboard dismissal, focus restoration, and narrow-viewport
 * clamping tests for `WebMCPStatus` and `BoundedPopup` (`src/ui/status.ts`).
 */
import { Signal } from '@lumino/signaling';

const mockState: {
  lastPopup: any;
  lastOptions: any;
  hoverBoxHook: ((popup: any) => void) | null;
} = {
  lastPopup: null,
  lastOptions: null,
  hoverBoxHook: null
};

jest.mock('@jupyterlab/notebook', () => ({ NotebookPanel: class {} }));

jest.mock('@lumino/widgets', () => {
  const { Signal: LuminoSignal } =
    jest.requireActual<typeof import('@lumino/signaling')>('@lumino/signaling');
  class FakeWidget {
    constructor(options?: { node?: any }) {
      this.node =
        options?.node ?? (globalThis as any).document.createElement('div');
      this.title = { caption: '' };
      this.disposed = new LuminoSignal(this);
    }
    node: any;
    title: { caption: string };
    disposed: Signal<any, void>;
    isDisposed = false;
    addClass(cls: string): void {
      this.node.classList.add(cls);
    }
    removeClass(cls: string): void {
      this.node.classList.remove(cls);
    }
    dispose(): void {
      if (this.isDisposed) {
        return;
      }
      this.isDisposed = true;
      this.node.remove();
      this.disposed.emit(undefined);
    }
  }
  return { Widget: FakeWidget };
});

jest.mock('@jupyterlab/statusbar', () => {
  const { Widget } = jest.requireMock<{ Widget: any }>('@lumino/widgets');
  class FakePopup extends Widget {
    constructor(options: {
      body: any;
      anchor: any;
      align?: 'left' | 'right';
      hasDynamicSize?: boolean;
    }) {
      super();
      this._body = options.body;
      this._anchor = options.anchor;
      this._align = options.align;
      this.node.appendChild(options.body.node);
      mockState.lastPopup = this;
      mockState.lastOptions = options;
    }
    _body: any;
    _anchor: any;
    _align: 'left' | 'right' | undefined;
    launch(): void {
      this._setGeometry();
      (globalThis as any).document.body.appendChild(this.node);
      this.node.addEventListener('keydown', this._onKeyDown);
    }
    onUpdateRequest(_msg: unknown): void {
      this._setGeometry();
    }
    triggerUpdate(): void {
      this.onUpdateRequest(undefined);
    }
    dispose(): void {
      this.node.removeEventListener('keydown', this._onKeyDown);
      super.dispose();
    }
    private _setGeometry(): void {
      mockState.hoverBoxHook?.(this);
    }
    private _onKeyDown = (event: any): void => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        event.preventDefault();
        this.dispose();
      }
    };
  }
  return { Popup: FakePopup };
});

import { BoundedPopup, WebMCPStatus } from '../../src/ui/status';
import { IWebMCPState } from '../../src/webmcp/types';

interface IFakeRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

class FakeClassList {
  private _set = new Set<string>();
  add(cls: string): void {
    this._set.add(cls);
  }
  remove(cls: string): void {
    this._set.delete(cls);
  }
  toggle(cls: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this._set.has(cls)) {
        this._set.delete(cls);
        return false;
      }
      this._set.add(cls);
      return true;
    }
    if (force) {
      this._set.add(cls);
    } else {
      this._set.delete(cls);
    }
    return force;
  }
  contains(cls: string): boolean {
    return this._set.has(cls);
  }
}

function bubbleKeyDown(
  start: FakeDomNode,
  key: string
): { defaultPrevented: boolean; propagationStopped: boolean } {
  let defaultPrevented = false;
  let propagationStopped = false;
  const event = {
    key,
    preventDefault: () => {
      defaultPrevented = true;
    },
    stopPropagation: () => {
      propagationStopped = true;
    }
  };
  for (let cur: FakeDomNode | null = start; cur; cur = cur.parentElement) {
    for (const listener of cur.keydownListeners()) {
      listener(event);
    }
    if (propagationStopped) {
      break;
    }
  }
  return { defaultPrevented, propagationStopped };
}

class FakeDomNode {
  constructor(readonly tagName: string) {}
  className = '';
  textContent = '';
  title = '';
  type = '';
  tabIndex = 0;
  onclick: (() => void) | null = null;
  children: FakeDomNode[] = [];
  parentElement: FakeDomNode | null = null;
  attributes = new Map<string, string>();
  classList = new FakeClassList();
  style: {
    left: string;
    top: string;
    visibility: string;
    zIndex: string;
  } = {
    left: '',
    top: '',
    visibility: '',
    zIndex: ''
  };
  rect: IFakeRect = {
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    width: 0,
    height: 0
  };
  private _listeners = new Map<string, Array<(event: any) => void>>();

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  addEventListener(type: string, fn: (event: any) => void): void {
    const list = this._listeners.get(type) ?? [];
    list.push(fn);
    this._listeners.set(type, list);
  }
  removeEventListener(type: string, fn: (event: any) => void): void {
    const list = this._listeners.get(type);
    if (!list) {
      return;
    }
    const idx = list.indexOf(fn);
    if (idx !== -1) {
      list.splice(idx, 1);
    }
  }
  appendChild(child: FakeDomNode): FakeDomNode {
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
  contains(node: FakeDomNode | null): boolean {
    for (let cur = node; cur; cur = cur.parentElement) {
      if (cur === this) {
        return true;
      }
    }
    return false;
  }
  focus(): void {
    (globalThis as any).document.activeElement = this;
  }
  getBoundingClientRect(): IFakeRect {
    const parsedLeft = Number.parseFloat(this.style.left);
    const parsedTop = Number.parseFloat(this.style.top);
    const left = Number.isFinite(parsedLeft) ? parsedLeft : this.rect.left;
    const top = Number.isFinite(parsedTop) ? parsedTop : this.rect.top;
    return {
      left,
      top,
      width: this.rect.width,
      height: this.rect.height,
      right: left + this.rect.width,
      bottom: top + this.rect.height
    };
  }
  querySelector(selector: string): FakeDomNode | null {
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
  findButton(text: string): FakeDomNode | null {
    for (const child of this.children) {
      if (child.tagName === 'button' && child.textContent === text) {
        return child;
      }
      const deeper = child.findButton(text);
      if (deeper) {
        return deeper;
      }
    }
    return null;
  }
  keydownListeners(): Array<(event: any) => void> {
    return [...(this._listeners.get('keydown') ?? [])];
  }
  dispatchKeyDown(key: string): {
    defaultPrevented: boolean;
    propagationStopped: boolean;
  } {
    return bubbleKeyDown(this, key);
  }
  click(): void {
    this.onclick?.();
    for (const listener of [...(this._listeners.get('click') ?? [])]) {
      listener({});
    }
  }
}

function makeRegistry(partial: Partial<IWebMCPState> = {}) {
  const changed = new Signal<unknown, void>({});
  return {
    changed,
    state: {
      available: false,
      toolCount: 0,
      toolNames: [],
      recent: [],
      ...partial
    }
  };
}

describe('WebMCPStatus diagnostics popup & BoundedPopup', () => {
  let savedDocument: unknown;
  let savedWindow: unknown;

  beforeEach(() => {
    savedDocument = (globalThis as any).document;
    savedWindow = (globalThis as any).window;
    const body = new FakeDomNode('body');
    (globalThis as any).document = {
      body,
      documentElement: body,
      activeElement: body,
      createElement: (tag: string) => new FakeDomNode(tag)
    };
    (globalThis as any).window = {
      innerWidth: 1280,
      innerHeight: 800
    };
    mockState.lastPopup = null;
    mockState.lastOptions = null;
    mockState.hoverBoxHook = null;
  });

  afterEach(() => {
    (globalThis as any).document = savedDocument;
    (globalThis as any).window = savedWindow;
  });

  it('toggles aria-expanded, opens a focused dialog, and restores focus on Escape', () => {
    const status = new WebMCPStatus(makeRegistry() as any);
    (status.node as any).rect = {
      left: 1120,
      right: 1260,
      top: 776,
      bottom: 800,
      width: 140,
      height: 24
    };

    expect(status.node.getAttribute('aria-haspopup')).toBe('dialog');
    expect(status.node.getAttribute('aria-expanded')).toBe('false');

    (status.node as any).focus();
    const openKey = (status.node as any).dispatchKeyDown('Enter');
    expect(openKey.defaultPrevented).toBe(true);
    expect(status.node.getAttribute('aria-expanded')).toBe('true');

    const popupBody = mockState.lastOptions.body.node as FakeDomNode;
    expect(popupBody.getAttribute('role')).toBe('dialog');
    expect(popupBody.getAttribute('aria-label')).toBe(
      'WebMCP status and diagnostics'
    );
    expect(popupBody.tabIndex).toBe(-1);
    expect((globalThis as any).document.activeElement).toBe(popupBody);
    expect(mockState.lastOptions.align).toBe('right');

    // Immediate Escape dismisses on the first keystroke and returns focus to the status item.
    const esc = popupBody.dispatchKeyDown('Escape');
    expect(esc.defaultPrevented).toBe(true);
    expect(esc.propagationStopped).toBe(true);
    expect(status.node.getAttribute('aria-expanded')).toBe('false');
    expect((globalThis as any).document.activeElement).toBe(status.node);

    status.dispose();
  });

  it('suppresses focus restore when clicking Open Agent panel or Try example proposal, or when clicking outside onto another control', () => {
    const openAgentPanel = jest.fn();
    const stageExampleProposal = jest.fn();
    const status = new WebMCPStatus(
      makeRegistry() as any,
      undefined,
      undefined,
      { openAgentPanel, stageExampleProposal }
    );
    (status.node as any).rect = {
      left: 1100,
      right: 1250,
      top: 776,
      bottom: 800,
      width: 150,
      height: 24
    };

    // 1. Open Agent panel button suppresses restore to status item.
    (status.node as any).click();
    let popupBody = mockState.lastOptions.body.node as FakeDomNode;
    const openBtn = popupBody.findButton('Open Agent panel')!;
    openBtn.focus();
    openBtn.click();
    expect(openAgentPanel).toHaveBeenCalledTimes(1);
    expect(status.node.getAttribute('aria-expanded')).toBe('false');
    expect((globalThis as any).document.activeElement).not.toBe(status.node);

    // 2. Try example proposal button suppresses restore to status item.
    (status.node as any).click();
    popupBody = mockState.lastOptions.body.node as FakeDomNode;
    const exampleBtn = popupBody.findButton('Try example proposal')!;
    exampleBtn.focus();
    exampleBtn.click();
    expect(stageExampleProposal).toHaveBeenCalledTimes(1);
    expect(status.node.getAttribute('aria-expanded')).toBe('false');
    expect((globalThis as any).document.activeElement).not.toBe(status.node);

    // 3. External click onto another focused control does not yank focus back.
    (status.node as any).click();
    const externalCell = new FakeDomNode('div');
    externalCell.focus();
    mockState.lastPopup.dispose();
    expect(status.node.getAttribute('aria-expanded')).toBe('false');
    expect((globalThis as any).document.activeElement).toBe(externalCell);

    status.dispose();
  });

  it('uses align: left when anchor.right < 398 on narrow viewports and clamps BoundedPopup into [8 .. innerWidth - 8] while clearing hidden state', () => {
    // 640px narrow viewport where HoverBox right-alignment would push left negative and hide the popup.
    (globalThis as any).window.innerWidth = 640;
    (globalThis as any).window.innerHeight = 450;

    const status = new WebMCPStatus(makeRegistry() as any);
    (status.node as any).rect = {
      left: 240,
      right: 360,
      top: 426,
      bottom: 450,
      width: 120,
      height: 24
    };

    mockState.hoverBoxHook = popup => {
      const node = popup._body.node as FakeDomNode;
      node.rect = {
        left: -40,
        right: 350,
        top: 140,
        bottom: 420,
        width: 390,
        height: 280
      };
      node.style.left = '-40px';
      node.style.top = '140px';
      node.style.visibility = 'hidden';
      node.style.zIndex = '-1000';
    };

    (status.node as any).click();
    expect(mockState.lastOptions.align).toBe('left');
    const bodyNode640 = mockState.lastOptions.body.node as FakeDomNode;
    expect(Number.parseFloat(bodyNode640.style.left)).toBe(8);
    expect(bodyNode640.style.visibility).toBe('');
    expect(bodyNode640.style.zIndex).toBe('');

    // Re-running onUpdateRequest at 720px where HoverBox overflows the right edge clamps cleanly to innerWidth - width - 8.
    (globalThis as any).window.innerWidth = 720;
    (globalThis as any).window.innerHeight = 500;
    mockState.hoverBoxHook = popup => {
      const node = popup._body.node as FakeDomNode;
      node.rect = {
        left: 380,
        right: 770,
        top: 180,
        bottom: 460,
        width: 390,
        height: 280
      };
      node.style.left = '380px';
      node.style.top = '180px';
      node.style.visibility = 'hidden';
      node.style.zIndex = '-1000';
    };

    (
      mockState.lastPopup as BoundedPopup & { triggerUpdate: () => void }
    ).triggerUpdate();
    const clampedLeft = Number.parseFloat(bodyNode640.style.left);
    expect(clampedLeft).toBe(322);
    expect(clampedLeft + 390).toBeLessThanOrEqual(720 - 8);
    expect(bodyNode640.style.visibility).toBe('');
    expect(bodyNode640.style.zIndex).toBe('');

    status.dispose();
  });
});
