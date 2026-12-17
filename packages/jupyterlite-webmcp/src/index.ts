import {
  ILayoutRestorer,
  JupyterFrontEnd,
  JupyterFrontEndPlugin
} from '@jupyterlab/application';
import { IDocumentManager } from '@jupyterlab/docmanager';
import { IDefaultFileBrowser } from '@jupyterlab/filebrowser';
import { INotebookTracker } from '@jupyterlab/notebook';
import { IStatusBar } from '@jupyterlab/statusbar';

import { ActivityLog } from './activity/model';
import { ActivityMarkers } from './activity/markers';
import { registerAccessCommands, AccessCommandIDs } from './access/commands';
import { AccessMarkers } from './access/markers';
import { AccessOverview } from './access/overview';
import { ProvenanceTracker } from './access/provenance';
import { downloadPlugin } from './jupyter/download';
import { IJupyterEnv } from './jupyter/workspace';
import { ProposeCommandIDs, registerProposeCommands } from './propose/commands';
import { ProposalMarkers } from './propose/markers';
import { ProposeStore } from './propose/store';
import { registerReviewCommands, ReviewCommandIDs } from './review/commands';
import { ReviewMarkers } from './review/markers';
import { ReviewStore } from './review/storage';
import { OutputSelectionTracker } from './selection/capture';
import {
  IActivityLog,
  IOutputSelectionTracker,
  IProposeStore,
  IReviewStore,
  IWebMCPRegistry
} from './tokens';
import { AskAboutCommandIDs, AskAboutOutputAffordance, registerAskAboutCommands } from './ui/askAbout';
import { PanelTab, WebMcpPanel } from './ui/panel';
import { WebMCPStatus } from './ui/status';
import { activateRestoredMainWidget } from './jupyter/restored';
import {
  collapseSidebarsForNarrowViewport,
  isCompactViewport,
  observeNarrowViewport
} from './jupyter/viewport';
import { WalkthroughRibbonHost } from './walkthrough/banner';
import { WalkthroughController } from './walkthrough/controller';
import { isWalkthroughRequested, SAMPLE_NOTEBOOK_PATH, WALKTHROUGH_QUERY_PARAM } from './walkthrough/spec';
import { WebMCPRegistry } from './webmcp/register';
import { buildTools } from './webmcp/tools';

/** Command ids for the Agent panel and browser-only walkthrough. */
export namespace WalkthroughCommandIDs {
  /** Reveal the right-sidebar Agent panel. */
  export const openAgentPanel = 'jupyterlite-webmcp:open-agent-panel';
  /** Stage the deterministic browser-only example proposal on the sample notebook. */
  export const stageExampleProposal = 'jupyterlite-webmcp:stage-example-proposal';
  /** Run prerequisite setup cells and the walkthrough target cell in Pyodide. */
  export const runWalkthroughCell = 'jupyterlite-webmcp:run-walkthrough-cell';
}

/**
 * Notebook review threads.
 *
 * Ordinary notebook functionality: create, reply to, resolve and navigate
 * comments anchored to cells, source ranges and outputs. No agent required.
 * Owns the store and the cosmetic per-cell markers; the Comments section
 * itself lives in the single Agent panel (`panelPlugin`, below), since
 * showing it requires the commands that need a panel to reveal.
 */
const reviewPlugin: JupyterFrontEndPlugin<ReviewStore> = {
  id: 'jupyterlite-webmcp:review',
  description: 'Threaded review comments stored in notebook metadata.',
  autoStart: true,
  requires: [INotebookTracker],
  provides: IReviewStore,
  activate: (app: JupyterFrontEnd, tracker: INotebookTracker): ReviewStore => {
    const store = new ReviewStore(tracker);

    const markers = new ReviewMarkers(tracker, store);
    app.shell.disposed.connect(() => markers.dispose());

    return store;
  }
};

/**
 * Per-cell and per-notebook agent access control and provenance.
 *
 * Ordinary notebook functionality: the human decides, per cell and per
 * notebook, what a connected agent may do with it (write/read/none), and
 * every cell keeps a bounded, coalesced trail of who last changed it. All
 * of it works exactly the same with no agent connected: the commands, the
 * markers, and the human-edit provenance listener never touch
 * `document.modelContext`.
 */
const accessPlugin: JupyterFrontEndPlugin<void> = {
  id: 'jupyterlite-webmcp:access',
  description:
    'Per-cell and per-notebook agent access control (write/read/none) and cell provenance history.',
  autoStart: true,
  requires: [INotebookTracker],
  optional: [IDefaultFileBrowser],
  activate: (
    app: JupyterFrontEnd,
    tracker: INotebookTracker,
    fileBrowser: IDefaultFileBrowser | null
  ): void => {
    registerAccessCommands({ app, tracker, fileBrowser });

    const markers = new AccessMarkers(tracker);
    app.shell.disposed.connect(() => markers.dispose());

    const provenance = new ProvenanceTracker(tracker);
    app.shell.disposed.connect(() => provenance.dispose());
  }
};

/**
 * Presence / activity layer.
 *
 * Shows, in the ordinary spirit of collaborative-editor presence, what each
 * participant — the human, or the browser agent accompanying them — is
 * touching right now and did recently. Additive: the tools plugin works
 * exactly the same with or without it. Just the bounded, in-memory log
 * itself: the Activity section and the cell/output presence markers (which
 * need a panel to reveal) live in `panelPlugin`, below.
 */
const activityPlugin: JupyterFrontEndPlugin<ActivityLog> = {
  id: 'jupyterlite-webmcp:activity',
  description: 'A bounded, in-memory log of recent tool activity.',
  autoStart: true,
  provides: IActivityLog,
  activate: (): ActivityLog => new ActivityLog()
};

/**
 * Propose/Deny mode.
 *
 * Owns the human-only Direct/Propose toggle and the pending-proposal state
 * machine (`src/propose/store.ts`), stands on its own exactly like
 * `activityPlugin` above, and registers the toggle commands. The tools
 * plugin takes it as an optional dependency so `jupyter_update_cell` still
 * works (in Direct mode, unchanged) if this plugin were ever unavailable.
 */
const proposePlugin: JupyterFrontEndPlugin<ProposeStore> = {
  id: 'jupyterlite-webmcp:propose',
  description: 'Propose/Deny mode: the Direct/Propose toggle and the pending-proposal state machine.',
  autoStart: true,
  provides: IProposeStore,
  activate: (app: JupyterFrontEnd): ProposeStore => {
    const store = new ProposeStore();
    registerProposeCommands(app, store);
    return store;
  }
};

/**
 * The single right-sidebar Agent panel.
 *
 * Consolidates what used to be two separate sidebar panels (Review,
 * Activity) plus the only complete place to configure per-cell agent access
 * (Access) into one restrained, tabbed panel - see `src/ui/panel.tsx`. Also
 * registers the review commands and the activity presence markers, since
 * both need a panel to reveal.
 */
const panelPlugin: JupyterFrontEndPlugin<void> = {
  id: 'jupyterlite-webmcp:panel',
  description:
    'The single right-sidebar Agent panel: capability detection, walkthrough, activity, review comments and per-cell access, in one place.',
  autoStart: true,
  requires: [INotebookTracker, IDocumentManager, IReviewStore, IActivityLog, IProposeStore],
  optional: [ILayoutRestorer, IWebMCPRegistry, IDefaultFileBrowser],
  activate: (
    app: JupyterFrontEnd,
    tracker: INotebookTracker,
    docManager: IDocumentManager,
    store: ReviewStore,
    log: ActivityLog,
    propose: ProposeStore,
    restorer: ILayoutRestorer | null,
    registry: WebMCPRegistry | null,
    fileBrowser: IDefaultFileBrowser | null
  ): void => {
    const startedFromLanding =
      typeof window !== 'undefined' && isWalkthroughRequested(window.location.search);

    const query = new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search);
    const initialPath = startedFromLanding || query.get(WALKTHROUGH_QUERY_PARAM) === '0'
      ? query.get('path')
      : null;

    const access = new AccessOverview(tracker);
    app.shell.disposed.connect(() => access.dispose());

    const env: IJupyterEnv = { app, docManager, tracker, fileBrowser };
    const shell = app.shell as JupyterFrontEnd.IShell & {
      collapseLeft?: () => void;
      collapseRight?: () => void;
    };

    const walkthrough = new WalkthroughController({
      env,
      propose,
      startedFromLanding,
      onBeforeFocusCell: () => {
        if (isCompactViewport()) {
          shell.collapseRight?.();
        }
      }
    });
    app.shell.disposed.connect(() => walkthrough.dispose());

    const panel = new WebMcpPanel({
      app,
      tracker,
      store,
      log,
      access,
      propose,
      registry,
      walkthrough
    });
    app.shell.add(panel, 'right', { rank: 900 });
    if (restorer) {
      restorer.add(panel, 'jupyterlite-webmcp-panel');
    }

    const openPanel = (
      tab?: PanelTab,
      options?: { focus?: boolean }
    ): void => {
      const shouldFocus = options?.focus !== false;
      if (tab) {
        panel.activateTab(tab);
      }
      if (shouldFocus) {
        const active =
          typeof document !== 'undefined' &&
          document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
        panel.requestFocus(active, tab);
      }
      if (isCompactViewport()) {
        shell.collapseLeft?.();
      }
      app.shell.activateById(panel.id);
      if (shouldFocus && panel.isAttached && panel.isVisible) {
        panel.activate();
      }
    };

    app.commands.addCommand(WalkthroughCommandIDs.openAgentPanel, {
      label: 'Open Agent Panel',
      caption: 'Show WebMCP connection status, walkthrough, activity, comments, and access controls.',
      execute: () => openPanel()
    });

    app.commands.addCommand(WalkthroughCommandIDs.stageExampleProposal, {
      label: 'Stage Example Proposal (No API Key)',
      caption:
        'Stage a deterministic example edit through the real inline Propose/Deny diff review flow.',
      execute: async () => {
        walkthrough.setRibbonVisible(true);
        await walkthrough.stageExampleProposal();
      }
    });

    app.commands.addCommand(WalkthroughCommandIDs.runWalkthroughCell, {
      label: 'Run Walkthrough Cell in Pyodide',
      caption: 'Run prerequisite cells and the walkthrough target cell locally in the browser.',
      execute: async () => {
        await walkthrough.runVerifiedCells();
      }
    });

    const ribbon = new WalkthroughRibbonHost({
      tracker,
      walkthrough,
      registry,
      openPanel
    });
    app.shell.disposed.connect(() => ribbon.dispose());

    registerReviewCommands({
      app,
      tracker,
      store,
      reveal: () => openPanel('comments')
    });

    const activityMarkers = new ActivityMarkers(tracker, log, {
      revealActivityPanel: () => openPanel('activity')
    });
    app.shell.disposed.connect(() => activityMarkers.dispose());

    const proposalMarkers = new ProposalMarkers(tracker, propose);
    app.shell.disposed.connect(() => proposalMarkers.dispose());

    const viewportObserver = observeNarrowViewport({
      onEnterNarrow: () => {
        const currentNotebook = tracker.currentWidget;
        if (
          initialPath &&
          currentNotebook &&
          !currentNotebook.isDisposed &&
          currentNotebook.context.path === initialPath
        ) {
          currentNotebook.addClass('jp-webmcp-demo-open');
        }
        collapseSidebarsForNarrowViewport({
          shell,
          tracker,
          panelNode: panel.node,
          panelId: panel.id,
          onPanelCollapsed: () => panel.clearReturnFocusTarget()
        });
      },
      onResize: () => {
        if (
          !app.shell.isDisposed &&
          !panel.isDisposed &&
          panel.isAttached &&
          panel.isVisible
        ) {
          panel.parent?.fit();
        }
      }
    });
    app.shell.disposed.connect(() => viewportObserver.dispose());

    // Lite opens ?path asynchronously and reveals the file browser. At phone
    // widths that can leave no space for the notebook, even after app.restored.
    // Reclaim it once when the requested document is ready, never on later tabs.
    const routedSample = startedFromLanding && initialPath === SAMPLE_NOTEBOOK_PATH;
    if (routedSample || (initialPath?.endsWith('.ipynb') && isCompactViewport())) {
      // The router's Show in File Browser command can activate the sidebar
      // again *after* the document is ready. Only observe its initial reveal.
      let reveal: Promise<unknown> | undefined;
      const onCommand = (_: unknown, command: { id: string; result: Promise<unknown> }) => {
        if (command.id === 'docmanager:show-in-file-browser') {
          reveal = command.result.catch(() => undefined);
        }
      };
      const onOpen = (): void => {
        const panel = tracker.currentWidget;
        if (!panel || panel.context.path !== initialPath) {
          return;
        }
        tracker.currentChanged.disconnect(onOpen);
        void Promise.all([app.restored, panel.context.ready]).then(async () => {
          app.commands.commandExecuted.disconnect(onCommand);
          await reveal;
          if (panel.isDisposed || app.shell.isDisposed || panel !== tracker.currentWidget ||
              panel.context.path !== initialPath) {
            return;
          }
          if (isCompactViewport()) {
            panel.addClass('jp-webmcp-demo-open');
            shell.collapseLeft?.();
            activateRestoredMainWidget(app.shell, tracker);
          } else if (routedSample) {
            activateRestoredMainWidget(app.shell, tracker);
            // Before this point the Agent panel would offer Open sample
            // instead of Stage proposal, despite the pending URL activation.
            openPanel('activity', { focus: false });
          }
        }, () => {
          app.commands.commandExecuted.disconnect(onCommand);
        });
      };
      app.commands.commandExecuted.connect(onCommand);
      tracker.currentChanged.connect(onOpen);
      app.shell.disposed.connect(() => {
        app.commands.commandExecuted.disconnect(onCommand);
        tracker.currentChanged.disconnect(onOpen);
      });
      onOpen();
    }

    const hasVisibleMainWidget = (): boolean => {
      for (const widget of app.shell.widgets('main')) {
        if (widget && !widget.isDisposed && widget.isAttached && widget.isVisible) {
          return true;
        }
      }
      return false;
    };

    const activateAfterRestore = (): void => {
      if (app.shell.isDisposed || app.shell.currentWidget) {
        return;
      }
      const activated = activateRestoredMainWidget(app.shell, tracker);
      if (activated || app.shell.currentWidget || hasVisibleMainWidget()) {
        return;
      }
      // If LayoutRestorer or ?path= attaches the first notebook after
      // app.restored resolves, wait once and activate only while the shell
      // has no current widget and focus is still unclaimed.
      let finished = false;
      const cleanup = (): void => {
        if (finished) {
          return;
        }
        finished = true;
        tracker.currentChanged.disconnect(onTracked);
        app.shell.currentChanged?.disconnect(onShellCurrent);
        app.shell.disposed.disconnect(cleanup);
      };
      const onShellCurrent = (): void => {
        if (app.shell.currentWidget) {
          cleanup();
        }
      };
      const onTracked = (): void => {
        if (finished || app.shell.isDisposed || app.shell.currentWidget) {
          cleanup();
          return;
        }
        const restored = tracker.currentWidget;
        if (!restored || restored.isDisposed) {
          return;
        }
        cleanup();
        const tryActivate = (): void => {
          if (app.shell.isDisposed || restored.isDisposed) {
            return;
          }
          activateRestoredMainWidget(app.shell, tracker);
        };
        if (restored.isAttached && restored.isVisible) {
          tryActivate();
          return;
        }
        void restored.context.ready.then(tryActivate, () => undefined);
      };
      tracker.currentChanged.connect(onTracked);
      app.shell.currentChanged?.connect(onShellCurrent);
      app.shell.disposed.connect(cleanup);
      onTracked();
    };

    void app.restored.then(async () => {
      if (app.shell.isDisposed) {
        return;
      }
      if (isCompactViewport()) {
        shell.collapseLeft?.();
      }
      if (!startedFromLanding) {
        activateAfterRestore();
        return;
      }
      // Opening twice makes the late URL activation take keyboard focus
      // from a guide action already in progress.
      if (routedSample) {
        if (isCompactViewport()) {
          shell.collapseRight?.();
        }
        activateAfterRestore();
        return;
      }
      if (!tracker.currentWidget && !initialPath) {
        await walkthrough.openSampleNotebook();
      }
      if (isCompactViewport()) {
        shell.collapseRight?.();
        activateAfterRestore();
      } else {
        activateAfterRestore();
        openPanel('activity', { focus: false });
      }
    });
  }
};

/**
 * Output-selection tracking and the human-handoff "Ask about..." commands.
 *
 * WebMCP cannot wake, notify, or interrupt an agent (see
 * the project's agent-collaboration notes). This plugin only ever prepares
 * bounded context — a captured output selection — for an explicit human
 * handoff, and works exactly the same with no agent connected.
 */
const outputSelectionPlugin: JupyterFrontEndPlugin<OutputSelectionTracker> = {
  id: 'jupyterlite-webmcp:output-selection',
  description: 'Tracks output-text selections and the "Ask about..." handoff commands.',
  autoStart: true,
  requires: [INotebookTracker],
  provides: IOutputSelectionTracker,
  activate: (app: JupyterFrontEnd, tracker: INotebookTracker): OutputSelectionTracker => {
    const outputSelection = new OutputSelectionTracker(tracker);
    app.shell.disposed.connect(() => outputSelection.dispose());

    registerAskAboutCommands({ app, tracker, outputSelection });

    const affordance = new AskAboutOutputAffordance(tracker, outputSelection);
    app.shell.disposed.connect(() => affordance.dispose());

    return outputSelection;
  }
};

/**
 * WebMCP tool registration.
 *
 * Progressive enhancement: when the browser exposes `document.modelContext`
 * the extension describes the notebook operations the user already has to
 * whatever agent is accompanying them. When it does not, nothing happens and
 * the application is unaffected.
 */
const webmcpPlugin: JupyterFrontEndPlugin<WebMCPRegistry> = {
  id: 'jupyterlite-webmcp:tools',
  description:
    'Expose the live JupyterLite workspace to a compatible browser agent through WebMCP.',
  autoStart: true,
  requires: [INotebookTracker, IDocumentManager, IReviewStore],
  optional: [IDefaultFileBrowser, IStatusBar, IActivityLog, IOutputSelectionTracker, IProposeStore],
  provides: IWebMCPRegistry,
  activate: (
    app: JupyterFrontEnd,
    tracker: INotebookTracker,
    docManager: IDocumentManager,
    review: ReviewStore,
    fileBrowser: IDefaultFileBrowser | null,
    statusBar: IStatusBar | null,
    activity: ActivityLog | null,
    outputSelection: OutputSelectionTracker | null,
    propose: ProposeStore | null
  ): WebMCPRegistry => {
    const env: IJupyterEnv = { app, docManager, tracker, fileBrowser };
    const registry = new WebMCPRegistry(activity ?? undefined);

    if (statusBar) {
      const item = new WebMCPStatus(registry, activity ?? undefined, tracker, {
        openAgentPanel: () => {
          void app.commands.execute(WalkthroughCommandIDs.openAgentPanel);
        },
        stageExampleProposal: () => {
          void app.commands.execute(WalkthroughCommandIDs.stageExampleProposal);
        }
      });
      statusBar.registerStatusItem('jupyterlite-webmcp:status', {
        item,
        align: 'right',
        rank: 100
      });
    }

    void app.started.then(() =>
      registry.register(buildTools(env, review, outputSelection ?? undefined, propose ?? undefined))
    );

    return registry;
  }
};

export {
  ReviewCommandIDs,
  AccessCommandIDs,
  AskAboutCommandIDs,
  ProposeCommandIDs,
  IReviewStore,
  IActivityLog,
  IOutputSelectionTracker,
  IProposeStore,
  IWebMCPRegistry
};

export default [
  downloadPlugin,
  reviewPlugin,
  accessPlugin,
  activityPlugin,
  proposePlugin,
  panelPlugin,
  outputSelectionPlugin,
  webmcpPlugin
];
