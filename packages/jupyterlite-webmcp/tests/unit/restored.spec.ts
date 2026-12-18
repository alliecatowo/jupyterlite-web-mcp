import {
  activateRestoredMainWidget,
  IFocusDocument,
  IFocusElement,
  IRestoredShell,
  IRestoredTracker,
  IRestoredWidget,
  isFocusUnclaimed,
  selectRestoredMainWidget
} from '../../src/jupyter/restored';

interface IFakeWidget extends IRestoredWidget {
  readonly kind: 'notebook' | 'launcher' | 'markdown';
  readonly path?: string;
}

function makeWidget(
  id: string,
  overrides: Partial<IFakeWidget> = {}
): IFakeWidget {
  return {
    id,
    kind: 'notebook',
    isDisposed: false,
    isAttached: true,
    isVisible: true,
    ...overrides
  };
}

function makeShell(options: {
  main?: IFakeWidget[];
  currentWidget?: IFakeWidget | null;
  isDisposed?: boolean;
}): {
  shell: IRestoredShell<IFakeWidget>;
  activateById: jest.Mock<void, [string]>;
} {
  const main = options.main ?? [];
  const activateById = jest.fn<void, [string]>();
  const shell: IRestoredShell<IFakeWidget> = {
    isDisposed: options.isDisposed ?? false,
    currentWidget: options.currentWidget ?? null,
    widgets(area?: string) {
      return area === 'main' ? main.values() : [].values();
    },
    activateById
  };
  return { shell, activateById };
}

function makeTracker(
  currentWidget: IFakeWidget | null
): IRestoredTracker<IFakeWidget> {
  return { currentWidget };
}

class FakeDomElement implements IFocusElement {
  constructor(
    readonly tagName: string,
    classes: string[] = [],
    readonly parentElement: FakeDomElement | null = null
  ) {
    this._classes = new Set(classes);
  }

  closest(selector: string): FakeDomElement | null {
    const className = selector.startsWith('.') ? selector.slice(1) : null;
    const matches = (node: FakeDomElement): boolean =>
      className
        ? node._classes.has(className)
        : node.tagName.toLowerCase() === selector.toLowerCase();
    if (matches(this)) {
      return this;
    }
    for (let node = this.parentElement; node; node = node.parentElement) {
      if (matches(node)) {
        return node;
      }
    }
    return null;
  }

  private readonly _classes: Set<string>;
}

function makeDoc(activeElement?: IFocusElement | null): {
  doc: IFocusDocument;
  body: FakeDomElement;
  documentElement: FakeDomElement;
} {
  const documentElement = new FakeDomElement('html');
  const body = new FakeDomElement('body', [], documentElement);
  const doc: IFocusDocument = {
    body,
    documentElement,
    activeElement: activeElement === undefined ? body : activeElement
  };
  return { doc, body, documentElement };
}

describe('selectRestoredMainWidget', () => {
  it('returns null immediately when shell.currentWidget is already set', () => {
    const active = makeWidget('nb-active', { path: 'customer-analysis.ipynb' });
    const other = makeWidget('nb-other', { path: 'other.ipynb' });
    const { shell } = makeShell({
      main: [active, other],
      currentWidget: active
    });

    expect(selectRestoredMainWidget(shell, makeTracker(other))).toBeNull();
  });

  it('returns null when the shell is disposed or main has no visible widgets', () => {
    const visible = makeWidget('nb-1');
    const disposedShell = makeShell({ main: [visible], isDisposed: true });
    expect(
      selectRestoredMainWidget(disposedShell.shell, makeTracker(visible))
    ).toBeNull();

    const emptyShell = makeShell({ main: [] });
    expect(
      selectRestoredMainWidget(emptyShell.shell, makeTracker(null))
    ).toBeNull();
  });

  it('selects a single visible restored or renamed NotebookPanel', () => {
    const renamed = makeWidget('nb-renamed', {
      path: 'temporary-renamed.ipynb'
    });
    const { shell } = makeShell({ main: [renamed], currentWidget: null });

    expect(selectRestoredMainWidget(shell, makeTracker(renamed))).toBe(renamed);
    expect(selectRestoredMainWidget(shell, makeTracker(null))).toBe(renamed);
  });

  it('ignores disposed or detached widgets even when isVisible is true', () => {
    const disposed = makeWidget('nb-disposed', {
      isDisposed: true,
      isAttached: true,
      isVisible: true
    });
    const detached = makeWidget('nb-detached', {
      isDisposed: false,
      isAttached: false,
      isVisible: true
    });
    const live = makeWidget('nb-live', { path: 'customer-analysis.ipynb' });

    const onlyBad = makeShell({ main: [disposed, detached] });
    expect(
      selectRestoredMainWidget(onlyBad.shell, makeTracker(disposed))
    ).toBeNull();

    const withLive = makeShell({ main: [disposed, detached, live] });
    expect(
      selectRestoredMainWidget(withLive.shell, makeTracker(disposed))
    ).toBe(live);
  });

  it('disambiguates multi-notebook tabs by selecting only the visible tab', () => {
    const hiddenTab0 = makeWidget('nb-tab-0', {
      path: 'customer-analysis.ipynb',
      isVisible: false
    });
    const visibleTab1 = makeWidget('nb-tab-1', {
      path: 'temporary-renamed.ipynb',
      isVisible: true
    });
    const { shell } = makeShell({
      main: [hiddenTab0, visibleTab1],
      currentWidget: null
    });

    // Even when tracker.currentWidget still points to hidden tab 0, only the
    // visible tab 1 may be selected.
    expect(selectRestoredMainWidget(shell, makeTracker(hiddenTab0))).toBe(
      visibleTab1
    );
  });

  it('selects a visible non-notebook tab instead of hijacking to a hidden notebook', () => {
    const hiddenNotebook = makeWidget('nb-hidden', {
      kind: 'notebook',
      path: 'customer-analysis.ipynb',
      isVisible: false
    });
    const launcher = makeWidget('launcher-1', {
      kind: 'launcher',
      isVisible: true
    });
    const { shell } = makeShell({
      main: [hiddenNotebook, launcher],
      currentWidget: null
    });

    expect(selectRestoredMainWidget(shell, makeTracker(hiddenNotebook))).toBe(
      launcher
    );

    const markdown = makeWidget('md-1', {
      kind: 'markdown',
      path: 'README.md',
      isVisible: true
    });
    const mdShell = makeShell({
      main: [hiddenNotebook, markdown],
      currentWidget: null
    });

    expect(
      selectRestoredMainWidget(mdShell.shell, makeTracker(hiddenNotebook))
    ).toBe(markdown);
  });

  it('handles split-pane layouts by preferring a visible tracked widget and returning null when ambiguous', () => {
    const leftPane = makeWidget('nb-left', { path: 'customer-analysis.ipynb' });
    const rightPane = makeWidget('nb-right', { path: 'needs-review.ipynb' });
    const hiddenPane = makeWidget('nb-hidden', {
      path: 'scratch.ipynb',
      isVisible: false
    });
    const { shell } = makeShell({
      main: [leftPane, rightPane, hiddenPane],
      currentWidget: null
    });

    expect(selectRestoredMainWidget(shell, makeTracker(rightPane))).toBe(
      rightPane
    );
    expect(selectRestoredMainWidget(shell, makeTracker(null))).toBeNull();
    expect(selectRestoredMainWidget(shell, makeTracker(hiddenPane))).toBeNull();
  });
});

describe('isFocusUnclaimed', () => {
  it('returns true when document is null/undefined or activeElement is null/undefined', () => {
    expect(isFocusUnclaimed(null)).toBe(true);
    expect(isFocusUnclaimed(undefined)).toBe(true);

    const { doc: nullActive } = makeDoc(null);
    expect(isFocusUnclaimed(nullActive)).toBe(true);

    const { body, documentElement } = makeDoc();
    expect(
      isFocusUnclaimed({ body, documentElement, activeElement: undefined })
    ).toBe(true);
  });

  it('returns true for body, documentElement, and elements inside .lm-mod-hidden', () => {
    const { doc, body, documentElement } = makeDoc();
    expect(isFocusUnclaimed(doc)).toBe(true);
    expect(
      isFocusUnclaimed({
        body,
        documentElement,
        activeElement: documentElement
      })
    ).toBe(true);

    const collapsedSidebar = new FakeDomElement(
      'div',
      ['lm-StackedPanel', 'lm-mod-hidden'],
      body
    );
    const hiddenDirButton = new FakeDomElement(
      'button',
      ['jp-DirListing-item'],
      collapsedSidebar
    );
    expect(
      isFocusUnclaimed({
        body,
        documentElement,
        activeElement: collapsedSidebar
      })
    ).toBe(true);
    expect(
      isFocusUnclaimed({
        body,
        documentElement,
        activeElement: hiddenDirButton
      })
    ).toBe(true);
  });

  it('returns false when focus is on a visible button, cell, textbox, or proposal banner', () => {
    const { body, documentElement } = makeDoc();
    const visibleControls = [
      new FakeDomElement('button', ['jp-webmcp-btn-primary'], body),
      new FakeDomElement('div', ['jp-Cell', 'jp-CodeCell'], body),
      new FakeDomElement('input', ['jp-webmcp-proposal-reason'], body),
      new FakeDomElement('div', ['jp-webmcp-proposal'], body)
    ];

    for (const control of visibleControls) {
      expect(
        isFocusUnclaimed({ body, documentElement, activeElement: control })
      ).toBe(false);
    }

    // Conservative fallback when an active object cannot be inspected.
    expect(isFocusUnclaimed({ body, documentElement, activeElement: {} })).toBe(
      false
    );
  });
});

describe('activateRestoredMainWidget', () => {
  it('activates a single visible restored or renamed notebook when focus is unclaimed', () => {
    const { body, documentElement } = makeDoc();
    const collapsedSidebar = new FakeDomElement('div', ['lm-mod-hidden'], body);
    const hiddenSidebarItem = new FakeDomElement(
      'button',
      [],
      collapsedSidebar
    );

    const unclaimedDocs: IFocusDocument[] = [
      { body, documentElement, activeElement: null },
      { body, documentElement, activeElement: body },
      { body, documentElement, activeElement: documentElement },
      { body, documentElement, activeElement: hiddenSidebarItem }
    ];

    for (const doc of unclaimedDocs) {
      const renamed = makeWidget('nb-renamed', {
        path: 'temporary-renamed.ipynb'
      });
      const { shell, activateById } = makeShell({
        main: [renamed],
        currentWidget: null
      });

      expect(activateRestoredMainWidget(shell, makeTracker(renamed), doc)).toBe(
        true
      );
      expect(activateById).toHaveBeenCalledTimes(1);
      expect(activateById).toHaveBeenCalledWith('nb-renamed');
    }
  });

  it('does not call activateById when shell.currentWidget is already set or shell is disposed', () => {
    const nb = makeWidget('nb-1');
    const { doc } = makeDoc();

    const active = makeShell({ main: [nb], currentWidget: nb });
    expect(activateRestoredMainWidget(active.shell, makeTracker(nb), doc)).toBe(
      false
    );
    expect(active.activateById).not.toHaveBeenCalled();

    const disposed = makeShell({ main: [nb], isDisposed: true });
    expect(
      activateRestoredMainWidget(disposed.shell, makeTracker(nb), doc)
    ).toBe(false);
    expect(disposed.activateById).not.toHaveBeenCalled();
  });

  it('never steals focus from a visible button, cell, textbox, or proposal banner', () => {
    const { body, documentElement } = makeDoc();
    const focusedControls = [
      new FakeDomElement('button', ['jp-webmcp-btn-primary'], body),
      new FakeDomElement('div', ['jp-Cell'], body),
      new FakeDomElement('textarea', ['cm-content'], body),
      new FakeDomElement(
        'div',
        ['jp-webmcp-proposal', 'jp-webmcp-proposal-example'],
        body
      )
    ];

    for (const control of focusedControls) {
      const nb = makeWidget('nb-1');
      const { shell, activateById } = makeShell({
        main: [nb],
        currentWidget: null
      });
      const doc: IFocusDocument = {
        body,
        documentElement,
        activeElement: control
      };

      expect(activateRestoredMainWidget(shell, makeTracker(nb), doc)).toBe(
        false
      );
      expect(activateById).not.toHaveBeenCalled();
    }
  });

  it('refuses activation when target has an empty id or split-pane selection is ambiguous', () => {
    const { doc } = makeDoc();

    const nameless = makeWidget('');
    const namelessShell = makeShell({ main: [nameless], currentWidget: null });
    expect(
      activateRestoredMainWidget(
        namelessShell.shell,
        makeTracker(nameless),
        doc
      )
    ).toBe(false);
    expect(namelessShell.activateById).not.toHaveBeenCalled();

    const left = makeWidget('pane-left');
    const right = makeWidget('pane-right');
    const splitShell = makeShell({ main: [left, right], currentWidget: null });
    expect(
      activateRestoredMainWidget(splitShell.shell, makeTracker(null), doc)
    ).toBe(false);
    expect(splitShell.activateById).not.toHaveBeenCalled();
  });

  it('activates only the visible tab when a hidden notebook is tracked', () => {
    const { doc } = makeDoc();
    const hiddenNotebook = makeWidget('nb-hidden', { isVisible: false });
    const visibleLauncher = makeWidget('launcher-visible', {
      kind: 'launcher',
      isVisible: true
    });
    const { shell, activateById } = makeShell({
      main: [hiddenNotebook, visibleLauncher],
      currentWidget: null
    });

    expect(
      activateRestoredMainWidget(shell, makeTracker(hiddenNotebook), doc)
    ).toBe(true);
    expect(activateById).toHaveBeenCalledTimes(1);
    expect(activateById).toHaveBeenCalledWith('launcher-visible');
  });
});
