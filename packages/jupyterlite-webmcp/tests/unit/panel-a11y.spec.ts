/**
 * Accessibility and keyboard focus tests for:
 * - Access per-cell rows (`src/access/panel.tsx`): zero nested interactive controls,
 *   sibling Jump + Toggle buttons, and Editable -> Read-only -> Hidden -> Editable cycling.
 * - Review thread cards (`src/review/panel.tsx`): zero nested interactive controls,
 *   `<button type="button" class="jp-webmcp-thread-header">` + sibling action buttons.
 * - `WebMcpPanel` (`src/ui/panel.tsx`): one-shot `requestFocus` + `onActivateRequest`,
 *   startup auto-open never stealing focus, and Close (`_collapseSidebar`) priority focus restore.
 */
import * as React from 'react';
import { Signal } from '@lumino/signaling';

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
    isDisposed = false;
    isHidden = false;
    addClass(cls: string): void {
      this.node.className = this.node.className
        ? `${this.node.className} ${cls}`
        : cls;
    }
    update(): void {
      // No-op in unit test harness.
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

import { cellAccess } from '../../src/access/guard';
import { renderAccessRow } from '../../src/access/panel';
import { renderThread } from '../../src/review/panel';
import { IThread } from '../../src/review/model';
import { WebMcpPanel } from '../../src/ui/panel';

function isInteractiveElement(el: React.ReactElement): boolean {
  if (
    el.type === 'button' ||
    el.type === 'a' ||
    el.type === 'input' ||
    el.type === 'select'
  ) {
    return true;
  }
  const props = el.props as Record<string, unknown>;
  if (props.role === 'button' || props.role === 'link') {
    return true;
  }
  if (typeof props.tabIndex === 'number' && props.tabIndex >= 0) {
    return true;
  }
  return false;
}

function collectElements(
  node: React.ReactNode,
  out: React.ReactElement[] = []
): React.ReactElement[] {
  if (Array.isArray(node)) {
    for (const child of node) {
      collectElements(child, out);
    }
  } else if (React.isValidElement(node)) {
    out.push(node);
    collectElements(
      (node.props as { children?: React.ReactNode }).children,
      out
    );
  }
  return out;
}

function assertNoNestedInteractives(
  node: React.ReactNode,
  insideInteractive = false
): void {
  if (Array.isArray(node)) {
    for (const child of node) {
      assertNoNestedInteractives(child, insideInteractive);
    }
    return;
  }
  if (!React.isValidElement(node)) {
    return;
  }
  const interactive = isInteractiveElement(node);
  if (interactive && insideInteractive) {
    throw new Error(
      `Nested interactive element detected: <${String(node.type)} className="${String(
        (node.props as Record<string, unknown>).className ?? ''
      )}">`
    );
  }
  assertNoNestedInteractives(
    (node.props as { children?: React.ReactNode }).children,
    insideInteractive || interactive
  );
}

function findClosest(start: FakeNode, selector: string): FakeNode | null {
  const parts = selector.split(',').map(s => s.trim());
  for (let cur: FakeNode | null = start; cur; cur = cur.parentElement) {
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

class FakeNode {
  constructor(readonly tagName: string) {}
  id = '';
  className = '';
  tabIndex = 0;
  hidden = false;
  isConnected = true;
  dataset: Record<string, string> = {};
  children: FakeNode[] = [];
  parentElement: FakeNode | null = null;
  display = 'block';
  visibility = 'visible';
  rectCount = 1;

  appendChild(child: FakeNode): FakeNode {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  contains(target: FakeNode | null): boolean {
    for (let cur = target; cur; cur = cur.parentElement) {
      if (cur === this) {
        return true;
      }
    }
    return false;
  }
  closest(selector: string): FakeNode | null {
    return findClosest(this, selector);
  }
  getClientRects(): unknown[] {
    return this.rectCount > 0 ? [{}] : [];
  }
  focus(): void {
    (globalThis as any).document.activeElement = this;
  }
  querySelector(selector: string): FakeNode | null {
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
            Boolean(n.closest('.jp-SideBar'))
        ) ?? null
      );
    }
    const cls = selector.replace(/^\./, '');
    return all.find(n => n.className.split(' ').includes(cls)) ?? null;
  }
  private _descendants(): FakeNode[] {
    const result: FakeNode[] = [];
    const visit = (n: FakeNode) => {
      for (const child of n.children) {
        result.push(child);
        visit(child);
      }
    };
    visit(this);
    return result;
  }
}

describe('Access & Review non-nested interactive controls', () => {
  it('renders Access rows with sibling Jump and Toggle buttons, zero nested interactives, and full access cycling', () => {
    const metadata: Record<string, unknown> = {};
    const cell = {
      id: 'cell-1',
      sharedModel: {
        getMetadata: (key?: string) => (key ? metadata[key] : { ...metadata }),
        setMetadata: (key: string, value: unknown) => {
          metadata[key] = value;
        },
        deleteMetadata: (key: string) => {
          delete metadata[key];
        }
      }
    };
    const panel = {
      context: {
        model: {
          cells: {
            get: () => cell
          }
        }
      }
    } as any;

    const cycleSequence = [
      { access: 'write' as const, label: 'Editable', expectedNext: 'read' },
      { access: 'read' as const, label: 'Read only', expectedNext: 'none' },
      { access: 'none' as const, label: 'Hidden', expectedNext: 'write' }
    ];

    const onChanged = jest.fn();
    for (const step of cycleSequence) {
      const tree = renderAccessRow(
        panel,
        {
          index: 0,
          cellId: 'cell-1',
          cellType: 'code',
          label: 'conversion_rate = converted / visitors',
          access: step.access,
          lastHistory: {
            actor: 'human',
            at: '2026-12-17T00:00:00.000Z',
            action: 'edited'
          }
        },
        onChanged
      );

      // Outer row is a plain container div, never an interactive role/tabstop.
      expect(tree.type).toBe('div');
      expect(tree.props.role).toBeUndefined();
      expect(tree.props.tabIndex).toBeUndefined();
      expect(tree.props.onClick).toBeUndefined();
      expect(tree.props.onKeyDown).toBeUndefined();

      // Zero nested interactive controls anywhere in the tree.
      assertNoNestedInteractives(tree);

      const all = collectElements(tree);
      const jumpBtn = all.find(el =>
        String(el.props.className ?? '').includes('jp-webmcp-accessJump')
      )!;
      const toggleBtn = all.find(el =>
        String(el.props.className ?? '').includes('jp-webmcp-accessToggle')
      )!;
      expect(jumpBtn.type).toBe('button');
      expect(jumpBtn.props.type).toBe('button');
      expect(jumpBtn.props['aria-label']).toBe(
        'Jump to cell 1: conversion_rate = converted / visitors'
      );
      expect(toggleBtn.type).toBe('button');
      expect(toggleBtn.props.type).toBe('button');
      expect(toggleBtn.props.children).toBe(step.label);

      // Activating toggle cycles Editable -> Read-only -> Hidden -> Editable and notifies immediately.
      toggleBtn.props.onClick();
      expect(cellAccess(cell as any)).toBe(step.expectedNext);
    }
    expect(onChanged).toHaveBeenCalledTimes(3);

    // Rapid consecutive activations on the same rendered toggle still advance via live cellAccess.
    const rapidTree = renderAccessRow(
      panel,
      {
        index: 0,
        cellId: 'cell-1',
        cellType: 'code',
        label: 'conversion_rate = converted / visitors',
        access: 'write'
      },
      onChanged
    );
    const rapidToggle = collectElements(rapidTree).find(el =>
      String(el.props.className ?? '').includes('jp-webmcp-accessToggle')
    )!;
    rapidToggle.props.onClick();
    expect(cellAccess(cell as any)).toBe('read');
    rapidToggle.props.onClick();
    expect(cellAccess(cell as any)).toBe('none');
    rapidToggle.props.onClick();
    expect(cellAccess(cell as any)).toBe('write');
    expect(onChanged).toHaveBeenCalledTimes(6);
  });

  it('renders Review threads with no outer interactive role and a native <button> header alongside action buttons', () => {
    const thread: IThread = {
      id: 't1',
      status: 'open',
      createdAt: '2026-12-17T00:00:00.000Z',
      updatedAt: '2026-12-17T00:00:00.000Z',
      anchor: { kind: 'cell', cellId: 'c1' },
      messages: [
        {
          id: 'm1',
          author: { kind: 'human', name: null },
          createdAt: '2026-12-17T00:00:00.000Z',
          body: 'Check denominator.'
        }
      ]
    };
    const store = {
      anchorStatus: () => ({ state: 'orphaned', cellIndex: 0 }),
      setStatus: jest.fn()
    } as any;
    const panel = {} as any;

    const tree = renderThread(store, panel, thread);

    expect(tree.type).toBe('div');
    expect(tree.props.className).toBe('jp-webmcp-thread');
    expect(tree.props.role).toBeUndefined();
    expect(tree.props.tabIndex).toBeUndefined();
    expect(tree.props.onClick).toBeUndefined();
    expect(tree.props.onKeyDown).toBeUndefined();

    assertNoNestedInteractives(tree);

    const all = collectElements(tree);
    const header = all.find(
      el => el.props.className === 'jp-webmcp-thread-header'
    )!;
    expect(header.type).toBe('button');
    expect(header.props.type).toBe('button');
    const actionButtons = all.filter(
      el => el.type === 'button' && el !== header
    );
    expect(actionButtons.map(b => b.props.children)).toEqual([
      'Reply',
      'Re-anchor',
      'Resolve'
    ]);
  });
});

describe('WebMcpPanel focus management on open and Close', () => {
  let savedDocument: unknown;
  let savedWindow: unknown;
  let root: FakeNode;

  beforeEach(() => {
    savedDocument = (globalThis as any).document;
    savedWindow = (globalThis as any).window;
    root = new FakeNode('body');
    (globalThis as any).document = {
      body: root,
      documentElement: root,
      activeElement: root,
      createElement: (tag: string) => new FakeNode(tag),
      querySelector: (selector: string) => root.querySelector(selector)
    };
    (globalThis as any).window = {
      getComputedStyle: (el: FakeNode) => ({
        display: el.display,
        visibility: el.visibility
      })
    };
  });

  afterEach(() => {
    (globalThis as any).document = savedDocument;
    (globalThis as any).window = savedWindow;
  });

  function createPanel(options?: {
    currentNotebook?: any;
    mainWidgets?: any[];
  }) {
    const collapseRight = jest.fn(() => {
      // Simulate Lumino hiding the right sidebar panel.
      panel.node.className += ' lm-mod-hidden';
      if (panel.node.contains((globalThis as any).document.activeElement)) {
        (globalThis as any).document.activeElement = root;
      }
    });
    const activateById = jest.fn();
    const shell = {
      isDisposed: false,
      currentWidget: null,
      collapseRight,
      activateById,
      widgets: () => options?.mainWidgets ?? []
    };
    const tracker = {
      currentWidget: options?.currentNotebook ?? null,
      currentChanged: new Signal<unknown, unknown>({})
    };
    const noopChanged = { changed: new Signal<unknown, void>({}) };
    const panel = new WebMcpPanel({
      app: { shell, commands: { execute: jest.fn() } } as any,
      tracker: tracker as any,
      store: noopChanged as any,
      log: { ...noopChanged, events: [] } as any,
      access: { ...noopChanged, rows: () => [] } as any,
      propose: { ...noopChanged, pending: [], mode: 'direct' } as any
    });
    root.appendChild(panel.node as any);
    const accessTab = new FakeNode('button');
    accessTab.id = 'jp-webmcp-tab-access';
    const closeBtn = new FakeNode('button');
    closeBtn.className = 'jp-webmcp-panelClose';
    (panel.node as any).appendChild(accessTab);
    (panel.node as any).appendChild(closeBtn);
    return { panel, shell, accessTab, closeBtn, collapseRight, activateById };
  }

  it('sets tabIndex=-1, ignores startup auto-open activation without requestFocus, and focuses requested tab one-shot', () => {
    const { panel, accessTab } = createPanel();
    expect(panel.node.tabIndex).toBe(-1);

    // Startup auto-open ({ focus: false }): does not call requestFocus, so onActivateRequest leaves activeElement alone.
    const existingCell = new FakeNode('div');
    existingCell.focus();
    (panel as any).onActivateRequest({});
    expect((globalThis as any).document.activeElement).toBe(existingCell);

    // Explicit user open: requestFocus focuses requested tab on activate, one-shot.
    const opener = new FakeNode('button');
    root.appendChild(opener);
    opener.focus();
    panel.requestFocus(opener as any, 'access');
    (panel as any).onActivateRequest({});
    expect((globalThis as any).document.activeElement).toBe(accessTab);

    // Subsequent unrelated activate does not steal focus back.
    existingCell.focus();
    (panel as any).onActivateRequest({});
    expect((globalThis as any).document.activeElement).toBe(existingCell);

    panel.dispose();
  });

  it('restores focus on Close in priority order: saved opener -> ribbon panel button -> active notebook -> right tab / restored main widget', () => {
    // Priority 1: saved visible opener (and clears _returnFocusTarget after restoring).
    const opener = new FakeNode('button');
    root.appendChild(opener);
    const ribbonBtn = new FakeNode('button');
    ribbonBtn.className = 'jp-webmcp-ribbon-panel';
    root.appendChild(ribbonBtn);
    const cellNode = new FakeNode('div');
    const notebook = {
      id: 'nb-1',
      isDisposed: false,
      isAttached: true,
      isVisible: true,
      content: { activeCell: { node: cellNode }, node: new FakeNode('div') },
      node: new FakeNode('div')
    };

    const { panel, closeBtn, activateById } = createPanel({
      currentNotebook: notebook
    });
    panel.requestFocus(opener as any, 'access');
    closeBtn.focus();
    (panel as any)._collapseSidebar();
    expect((globalThis as any).document.activeElement).toBe(opener);

    // Second close without re-opening via opener: saved target was cleared, so falls through to Priority 2 (.jp-webmcp-ribbon-panel).
    panel.node.className = 'jp-webmcp-Panel';
    closeBtn.focus();
    (panel as any)._collapseSidebar();
    expect((globalThis as any).document.activeElement).toBe(ribbonBtn);

    // Hide ribbon button -> Priority 3: active visible notebook.
    ribbonBtn.hidden = true;
    panel.node.className = 'jp-webmcp-Panel';
    closeBtn.focus();
    (panel as any)._collapseSidebar();
    expect(activateById).toHaveBeenCalledWith('nb-1');
    expect((globalThis as any).document.activeElement).toBe(cellNode);

    panel.dispose();

    // Priority 4a: right-sidebar Agent tab when no notebook is open.
    const sideBar = new FakeNode('div');
    sideBar.className = 'jp-SideBar jp-mod-right';
    const agentTab = new FakeNode('li');
    agentTab.className = 'lm-TabBar-tab';
    agentTab.dataset.id = 'jupyterlite-webmcp-panel';
    sideBar.appendChild(agentTab);
    root.appendChild(sideBar);

    const noNb = createPanel({ currentNotebook: null });
    noNb.closeBtn.focus();
    (noNb.panel as any)._collapseSidebar();
    expect((globalThis as any).document.activeElement).toBe(agentTab);
    noNb.panel.dispose();

    // Priority 4b: activateRestoredMainWidget fallback when right tab is hidden too.
    agentTab.hidden = true;
    const launcher = {
      id: 'launcher-1',
      isDisposed: false,
      isAttached: true,
      isVisible: true
    };
    const fallback = createPanel({
      currentNotebook: null,
      mainWidgets: [launcher]
    });
    fallback.closeBtn.focus();
    (fallback.panel as any)._collapseSidebar();
    expect(fallback.activateById).toHaveBeenCalledWith('launcher-1');
    fallback.panel.dispose();
  });
});
