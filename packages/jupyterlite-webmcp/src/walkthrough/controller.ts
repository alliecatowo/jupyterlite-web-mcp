/**
 * Orchestrates the browser-only, no-key deterministic example proposal
 * walkthrough through the exact same `ProposeStore` / `proposeUpdateCell` /
 * `ProposalMarkers` / `updateCell` review pipeline that connected WebMCP
 * agents use, plus real in-browser execution on the notebook's Pyodide kernel.
 */
import { CodeCell, ICodeCellModel } from '@jupyterlab/cells';
import { INotebookModel, NotebookPanel } from '@jupyterlab/notebook';
import { IDisposable } from '@lumino/disposable';
import { ISignal, Signal } from '@lumino/signaling';

import { findCellIndexById } from '../jupyter/cells';
import { ToolError } from '../jupyter/errors';
import { revealCell } from '../jupyter/focus';
import { serializeOutputs, summarizeOutputs } from '../jupyter/outputs';
import { hashCellSource } from '../jupyter/revisions';
import { IJupyterEnv } from '../jupyter/workspace';
import { ProposeStore } from '../propose/store';
import { proposeUpdateCell } from '../propose/tools';
import { describeRuntimeSupport, IRuntimeEnvironment, sampleRuntimeReady } from '../ui/runtimeSupport';
import {
  ExampleProposalMatch,
  IExampleProposalCandidate,
  IWalkthroughCell,
  isSampleCode,
  matchExampleProposal,
  SAMPLE_NOTEBOOK_PATH
} from './spec';

/** Lifecycle phase of the deterministic browser-only walkthrough. */
export type WalkthroughPhase =
  | 'idle'
  | 'pending'
  | 'denied'
  | 'accepted'
  | 'conflict'
  | 'blocked'
  | 'running'
  | 'executed'
  | 'error';

/** Observable UI state for the Agent panel and notebook walkthrough ribbon. */
export interface IWalkthroughState {
  phase: WalkthroughPhase;
  activeProposalId: string | null;
  targetCellId: string | null;
  notebookPath: string | null;
  title: string | null;
  message: string | null;
  detail: string | null;
  errorCode: string | null;
  denyReason: string | null;
  outputPreview: string | null;
  executionCount: number | null;
  showRibbon: boolean;
  startedFromLanding: boolean;
}

/** Options accepted by {@link WalkthroughController}. */
export interface IWalkthroughControllerOptions {
  env: IJupyterEnv;
  propose: ProposeStore;
  startedFromLanding: boolean;
  onBeforeFocusCell?: () => void;
}

function readCells(model: INotebookModel): IWalkthroughCell[] {
  const result: IWalkthroughCell[] = [];
  for (let i = 0; i < model.cells.length; i++) {
    const cell = model.cells.get(i);
    result.push({
      id: cell.id,
      type: cell.type,
      source: cell.sharedModel.getSource()
    });
  }
  return result;
}

function rawOutputs(model: ICodeCellModel): unknown[] {
  const json = model.sharedModel.toJSON() as { outputs?: unknown[] };
  return json.outputs ?? [];
}

function isVisibleActionElement(el: HTMLElement | null): el is HTMLElement {
  if (!el || el.hidden || el.isConnected === false) {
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

function firstErrorOutput(
  outputs: unknown[]
): { ename: string; evalue: string } | null {
  for (let i = 0; i < outputs.length; i++) {
    const output = outputs[i] as Record<string, unknown>;
    if (output && output.output_type === 'error') {
      const serialized = serializeOutputs([output]).outputs[0];
      return {
        ename: serialized.ename || 'Error',
        evalue: serialized.evalue || ''
      };
    }
  }
  return null;
}

/**
 * Drives the browser-only deterministic proposal walkthrough and real cell
 * execution without faking WebMCP or touching `document.modelContext`.
 */
export class WalkthroughController implements IDisposable {
  constructor(options: IWalkthroughControllerOptions) {
    this._env = options.env;
    this._propose = options.propose;
    this._onBeforeFocusCell = options.onBeforeFocusCell;
    this._state = {
      phase: 'idle',
      activeProposalId: null,
      targetCellId: null,
      notebookPath: null,
      title: null,
      message: null,
      detail: null,
      errorCode: null,
      denyReason: null,
      outputPreview: null,
      executionCount: null,
      showRibbon: options.startedFromLanding,
      startedFromLanding: options.startedFromLanding
    };

    this._env.tracker.currentChanged.connect(this._onNotebookChanged, this);
    this._propose.changed.connect(this._onProposeChanged, this);
    this._watchNotebook();
  }

  get isDisposed(): boolean {
    return this._isDisposed;
  }

  get changed(): ISignal<WalkthroughController, void> {
    return this._changed;
  }

  get state(): IWalkthroughState {
    // Selecting a different notebook resets the guide. Show the hint again
    // on return without replacing a new review or another notebook's status.
    if (
      this._slowRun &&
      this._slowRun.panel === this._env.tracker.currentWidget &&
      !this._slowRun.panel.isDisposed &&
      !this._slowRun.panel.context.isDisposed &&
      this._slowRun.panel.context.path === this._slowRun.path &&
      (this._state.phase === 'running' || this._state.phase === 'idle')
    ) {
      return {
        ...this._state,
        message:
          'Still waiting for Python. If stuck, check your connection, save all work and reload.',
        detail: [
          'The first download can take a while. After reloading, choose Run sample to start again.',
          describeRuntimeSupport(
            typeof window === 'undefined' ? null : (window as IRuntimeEnvironment)
          ).startHint
        ]
          .filter(Boolean)
          .join(' ')
      };
    }
    return this._state;
  }

  dispose(): void {
    if (this._isDisposed) {
      return;
    }
    this._isDisposed = true;
    this._clearRunHint();
    this._env.tracker.currentChanged.disconnect(this._onNotebookChanged, this);
    this._propose.changed.disconnect(this._onProposeChanged, this);
    this._unwatchNotebook();
    Signal.clearData(this);
  }

  /** A run settling after a notebook switch still owns the execution lock. */
  get isRunInFlight(): boolean {
    return this._running;
  }

  /** Inspects the currently focused notebook for a deterministic proposal match. */
  inspectCurrent(): ExampleProposalMatch {
    const panel = this._env.tracker.currentWidget;
    if (!panel || panel.isDisposed || !panel.context.model) {
      return matchExampleProposal(null, []);
    }
    return matchExampleProposal(
      panel.context.path,
      readCells(panel.context.model)
    );
  }

  /** Shows or hides the compact notebook walkthrough ribbon. */
  setRibbonVisible(visible: boolean): void {
    if (this._state.showRibbon === visible) {
      return;
    }
    this._update({ showRibbon: visible });
  }

  /** Opens the bundled `customer-analysis.ipynb` sample notebook. */
  async openSampleNotebook(): Promise<NotebookPanel | null> {
    try {
      const widget = await this._env.app.commands.execute('docmanager:open', {
        path: SAMPLE_NOTEBOOK_PATH
      });
      const panel =
        (widget instanceof NotebookPanel ? widget : null) ??
        this._findOpenNotebook(SAMPLE_NOTEBOOK_PATH) ??
        this._env.tracker.currentWidget;
      if (!panel || panel.isDisposed) {
        return null;
      }
      await panel.context.ready;
      if (
        this._isDisposed ||
        panel.isDisposed ||
        panel.context.path !== SAMPLE_NOTEBOOK_PATH
      ) {
        return null;
      }
      this._env.app.shell.activateById(panel.id);
      this._update({
        phase: 'idle',
        notebookPath: panel.context.path,
        errorCode: null,
        message: 'Try a local edit. No API key needed.',
        detail: null
      });
      return panel;
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      this._update({
        phase: 'error',
        errorCode: 'OPEN_FAILED',
        message: 'Could not open customer-analysis.ipynb.',
        detail
      });
      return null;
    }
  }

  /** Scrolls the target cell (and any pending inline proposal banner) into view. */
  async focusTargetCell(cellId?: string): Promise<void> {
    const panel = this._env.tracker.currentWidget;
    if (!panel || panel.isDisposed) {
      return;
    }
    const targetId = cellId ?? this._state.targetCellId ?? 'conversion-rate';
    const index = findCellIndexById(panel.context.model, targetId);
    if (index === -1) {
      return;
    }
    this._onBeforeFocusCell?.();
    const selection = this._notebookSelection;
    const cellWidget = await revealCell(panel, index);
    if (
      this._isCurrentNotebook(panel, selection) &&
      cellWidget &&
      !cellWidget.isDisposed &&
      typeof requestAnimationFrame === 'function'
    ) {
      requestAnimationFrame(() => {
        if (
          !this._isCurrentNotebook(panel, selection) ||
          cellWidget.isDisposed
        ) {
          return;
        }
        const banner = cellWidget.node.querySelector<HTMLElement>(
          '.jp-webmcp-proposal'
        );
        if (
          banner?.isConnected &&
          typeof banner.scrollIntoView === 'function'
        ) {
          if (!banner.contains(document.activeElement)) {
            banner.focus({ preventScroll: true });
          }
          banner.scrollIntoView({ block: 'center', behavior: 'auto' });
        }
      });
    }
  }

  /**
   * Stages a real deterministic proposal through `proposeUpdateCell` — the
   * exact same review, diff, access-guard, and sourceHash pipeline used by
   * `jupyter_update_cell`.
   */
  async stageExampleProposal(
    options: { useFollowUp?: boolean } = {}
  ): Promise<void> {
    let panel = this._env.tracker.currentWidget;
    if (!panel || panel.isDisposed) {
      panel = await this.openSampleNotebook();
    }
    if (!panel || panel.isDisposed) {
      return;
    }
    await panel.context.ready;

    if (panel !== this._env.tracker.currentWidget || this._running) {
      return;
    }
    let match = this.inspectCurrent();
    if (match.kind === 'wrong-notebook') {
      panel = await this.openSampleNotebook();
      if (!panel || panel.isDisposed) {
        return;
      }
      match = this.inspectCurrent();
    }

    let candidate: IExampleProposalCandidate | null = null;
    if (match.kind === 'ready') {
      candidate = match.candidate;
    } else if (
      match.kind === 'already-applied' &&
      options.useFollowUp &&
      match.followUpCandidate
    ) {
      candidate = match.followUpCandidate;
    } else if (match.kind === 'already-applied') {
      this._update({
        phase: 'accepted',
        notebookPath: match.notebookPath,
        targetCellId: match.cellId,
        errorCode: null,
        message: match.message,
        detail:
          'Run the cell below to verify the updated conversion rate in Pyodide.'
      });
      await this.focusTargetCell(match.cellId);
      return;
    } else if (match.kind === 'customized') {
      this._update({
        phase: 'conflict',
        notebookPath: match.notebookPath,
        targetCellId: match.cellId,
        errorCode: 'CUSTOMIZED_CELL',
        message: 'Your custom cell edits were preserved.',
        detail: match.message
      });
      await this.focusTargetCell(match.cellId);
      return;
    }

    if (
      !candidate ||
      panel !== this._env.tracker.currentWidget ||
      candidate.notebookPath !== panel.context.path
    ) {
      return;
    }

    const existing = this._propose.pendingFor({
      notebookPath: panel.context.path,
      cellId: candidate.cellId
    });
    if (existing && existing.origin !== 'example') {
      this._update({
        phase: 'error',
        errorCode: 'PROPOSAL_ALREADY_PENDING',
        message: 'Review the pending agent edit before trying the example.',
        detail: null
      });
      await this.focusTargetCell(existing.cellId);
      return;
    }
    if (existing) {
      this._update({
        phase: 'pending',
        activeProposalId: existing.id,
        targetCellId: existing.cellId,
        notebookPath: existing.notebookPath,
        title: candidate.title,
        message: 'Example proposal is already waiting below the cell.',
        detail: 'Inspect the inline diff and choose Accept or Deny.',
        errorCode: null
      });
      await this.focusTargetCell(existing.cellId);
      return;
    }

    const index = findCellIndexById(panel.context.model, candidate.cellId);
    if (index === -1) {
      this._update({
        phase: 'error',
        errorCode: 'CELL_NOT_FOUND',
        message: 'Could not find the target cell in this notebook.',
        detail: null
      });
      return;
    }

    const cellModel = panel.context.model.cells.get(index);
    const expectedSourceHash = hashCellSource(cellModel.type, candidate.before);

    // Explicit human click on the walkthrough CTA turns Propose mode on so the
    // UI accurately reflects that edits wait for inline Accept/Deny.
    if (this._propose.mode !== 'propose') {
      this._propose.setMode('propose');
    }

    this._onBeforeFocusCell?.();
    const revealedCell = await revealCell(panel, index);

    if (
      panel.isDisposed ||
      panel !== this._env.tracker.currentWidget ||
      panel.context.path !== candidate.notebookPath
    ) {
      return;
    }
    // Note: `proposeUpdateCell` awaits `resolveNotebook` before calling
    // `proposeStore.propose(...)`, so `_onProposeChanged` below transitions
    // `phase` to `'pending'` and scrolls the newly painted banner into view
    // as soon as the proposal actually exists in the store.
    this._stagingTarget = {
      notebookPath: panel.context.path,
      cellId: candidate.cellId,
      title: candidate.title
    };

    const pendingCall = proposeUpdateCell(this._env, this._propose, {
      notebookPath: panel.context.path,
      cellId: candidate.cellId,
      source: candidate.after,
      expectedSourceHash,
      origin: 'example',
      summary: candidate.summary
    });

    if (revealedCell && !revealedCell.isDisposed) {
      this._syncPendingProposal(revealedCell.node);
    } else {
      this._syncPendingProposal();
    }

    try {
      const outcome = await pendingCall;
      if (
        this._isDisposed ||
        panel.isDisposed ||
        panel.context.path !== candidate.notebookPath ||
        this._env.tracker.currentWidget !== panel
      ) {
        return;
      }
      if (outcome.status === 'denied') {
        this._update({
          phase: 'denied',
          activeProposalId: null,
          targetCellId: candidate.cellId,
          notebookPath: panel.context.path,
          denyReason: outcome.reason,
          errorCode: null,
          message: 'Proposal denied — cell source was not changed.',
          detail: outcome.reason
            ? `Returned PROPOSAL_DENIED with reason: "${outcome.reason}". Stage it again whenever you are ready.`
            : 'Returned PROPOSAL_DENIED (no reason given). Stage it again whenever you are ready.'
        });
      } else {
        this._update({
          phase: 'accepted',
          activeProposalId: null,
          targetCellId: candidate.cellId,
          notebookPath: panel.context.path,
          errorCode: null,
          denyReason: null,
          message: 'Edit applied. Run setup and conversion.',
          detail:
            'Run repeats the three setup cells and then runs conversion-rate.'
        });
      }
    } catch (err) {
      if (
        this._isDisposed ||
        panel.isDisposed ||
        panel.context.path !== candidate.notebookPath ||
        this._env.tracker.currentWidget !== panel
      ) {
        return;
      }
      this._stagingTarget = null;
      if (err instanceof ToolError) {
        if (err.code === 'STALE_CELL') {
          this._update({
            phase: 'conflict',
            activeProposalId: null,
            targetCellId: candidate.cellId,
            notebookPath: panel.context.path,
            errorCode: err.code,
            message: 'Your manual edit won (STALE_CELL).',
            detail:
              'The cell changed while the proposal was open, so Accept refused to overwrite your edit.'
          });
          return;
        }
        if (
          err.code === 'CELL_ACCESS_DENIED' ||
          err.code === 'NOTEBOOK_ACCESS_DENIED' ||
          err.code === 'CELL_NOT_FOUND' ||
          err.code === 'NOTEBOOK_NOT_FOUND'
        ) {
          this._update({
            phase: 'blocked',
            activeProposalId: null,
            targetCellId: candidate.cellId,
            notebookPath: panel.context.path,
            errorCode: err.code,
            message: `Blocked by your access rules (${err.code}).`,
            detail: err.message
          });
          return;
        }
        this._update({
          phase: 'error',
          activeProposalId: null,
          targetCellId: candidate.cellId,
          notebookPath: panel.context.path,
          errorCode: err.code,
          message: err.message,
          detail: null
        });
        return;
      }
      this._update({
        phase: 'error',
        activeProposalId: null,
        errorCode: 'INTERNAL_ERROR',
        message: err instanceof Error ? err.message : String(err),
        detail: null
      });
    }
  }

  /** Replay setup on every run. Saved counts say nothing about this kernel. */
  async runVerifiedCells(): Promise<void> {
    if (this._running || this._isDisposed) {
      return;
    }
    const panel = this._env.tracker.currentWidget;
    const path = panel?.context.path;
    const selection = this._notebookSelection;
    const fail = (
      errorCode: string,
      message: string,
      detail: string | null = null
    ) => {
      if (
        !this._isDisposed &&
        this._notebookSelection === selection &&
        (!panel || this._isCurrentNotebook(panel, selection))
      ) {
        this._update({
          phase: 'error',
          errorCode,
          message,
          detail,
          executionCount: null,
          outputPreview: null
        });
      }
    };
    if (!panel || panel.isDisposed || !path) {
      fail('NO_ACTIVE_NOTEBOOK', 'Open the sample notebook first.');
      return;
    }

    this._running = true;
    let current = 'setup';
    try {
      await panel.context.ready;
      if (
        !this._isCurrentNotebook(panel, selection) ||
        panel.context.path !== path
      ) {
        return;
      }
      const match = this.inspectCurrent();
      if (match.kind !== 'already-applied' || match.notebookPath !== path) {
        fail('NOT_READY', 'Review and accept the sample edit before running.');
        return;
      }
      if (
        this._propose.pendingFor({ notebookPath: path, cellId: match.cellId })
      ) {
        await this.focusTargetCell(match.cellId);
        return;
      }
      const model = panel.context.model;
      const sourceRevision = this._sourceRevision;
      const ids = [...match.prerequisiteCellIds, match.cellId];
      const cells = readCells(model);
      const plan = ids.map(id => cells.find(cell => cell.id === id));
      for (const [index, cell] of plan.entries()) {
        if (!cell || !isSampleCode(path, cell)) {
          fail(
            'CUSTOMIZED_CELL',
            'Check “' + ids[index] + '” before running.',
            'A sample cell is missing or changed. Review your code and run custom cells manually.'
          );
          return;
        }
      }
      this._update({
        phase: 'running',
        notebookPath: path,
        targetCellId: match.cellId,
        errorCode: null,
        executionCount: null,
        outputPreview: null,
        message: 'Running setup and conversion…',
        detail: 'The first run downloads Python packages in this tab.'
      });
      // A failed cold download can leave the kernel connected but silent.
      // Elapsed time alone cannot tell us whether execution has stopped.
      this._runHintTimer = window.setTimeout(() => {
        if (!panel.isDisposed && !panel.context.isDisposed) {
          this._slowRun = { panel, path };
          this._changed.emit();
        }
      }, 15_000);
      this._onBeforeFocusCell?.();
      await panel.sessionContext.ready;
      const kernel = panel.sessionContext.session?.kernel;
      if (!kernel || kernel.name !== 'python') {
        fail(
          'KERNEL_UNAVAILABLE',
          'Select the sample Python kernel to run.',
          'You can still edit cells, review changes and save your notebook.'
        );
        return;
      }

      // A remote JupyterLab kernel does not need a local worker. In Lite,
      // give an activating worker time to take control before running cells.
      if (
        typeof document !== 'undefined' &&
        document.querySelector('#jupyter-config-data[data-jupyter-lite-root]') &&
        !(await sampleRuntimeReady(window))
      ) {
        fail(
          'RUNTIME_UNAVAILABLE',
          'Python needs a service worker. Wait or allow service workers, then retry.',
          'Your edit is kept. Save before reloading. You can still review and export.'
        );
        return;
      }

      const unchanged = () =>
        this._isCurrentNotebook(panel, selection) &&
        this._sourceRevision === sourceRevision &&
        panel.context.path === path &&
        panel.sessionContext.session?.kernel === kernel &&
        plan.every(cell => {
          if (!cell) {
            return false;
          }
          const index = findCellIndexById(model, cell.id);
          const live = index < 0 ? null : model.cells.get(index);
          return (
            live?.type === 'code' &&
            live.sharedModel.getSource() === cell.source
          );
        });
      for (const id of ids) {
        current = id;
        if (!unchanged()) {
          fail(
            'STALE_CELL',
            'Notebook or kernel changed. Review before retrying.'
          );
          return;
        }
        const widget = await revealCell(panel, findCellIndexById(model, id));
        if (
          !(widget instanceof CodeCell) ||
          widget.isDisposed ||
          widget.model.id !== id ||
          !unchanged()
        ) {
          fail(
            'CELL_NOT_FOUND',
            'Could not run “' + id + '”. Check the sample cells.'
          );
          return;
        }
        const reply = await CodeCell.execute(widget, panel.sessionContext, {
          deletedCells: model.deletedCells,
          recordTiming: true
        });
        if (!unchanged() || widget.isDisposed) {
          fail('STALE_CELL', 'Notebook or kernel changed during execution.');
          return;
        }
        const outputs = rawOutputs(widget.model);
        const error = firstErrorOutput(outputs);
        if (error) {
          fail(
            error.ename,
            'Cell “' + id + '” raised ' + error.ename + '.',
            error.evalue
          );
          return;
        }
        if (
          reply?.content.status !== 'ok' ||
          widget.model.executionCount === null
        ) {
          fail('EXECUTION_ERROR', 'Python did not finish “' + id + '”.');
          return;
        }
        if (id === match.cellId) {
          const summary = summarizeOutputs(outputs);
          if (!outputs.length || !/conversion rate: [0-9.]+%/.test(summary)) {
            fail(
              'NO_OUTPUT',
              'No conversion output received. Check the cell and try again.'
            );
            return;
          }
          this._update({
            phase: 'executed',
            notebookPath: path,
            targetCellId: id,
            errorCode: null,
            executionCount: widget.model.executionCount,
            outputPreview: summary,
            message: 'Run complete.',
            detail: 'Setup and conversion ran in the notebook kernel.'
          });
        }
      }
    } catch (err) {
      fail(
        'EXECUTION_ERROR',
        'Could not run “' + current + '”. Check the kernel and try again.',
        err instanceof Error ? err.message : String(err)
      );
    } finally {
      this._clearRunHint();
      this._running = false;
      if (!this._isDisposed) {
        this._changed.emit();
      }
    }
  }

  private _clearRunHint(): void {
    window.clearTimeout(this._runHintTimer);
    this._runHintTimer = undefined;
    this._slowRun = null;
  }

  private _runHintTimer: number | undefined;
  private _slowRun: { panel: NotebookPanel; path: string } | null = null;
  private _running = false;
  private _notebookSelection = 0;
  private _sourceRevision = 0;
  private _watchedPanel: NotebookPanel | null = null;
  private _watchedModel: INotebookModel | null = null;
  private _watchedSources: string | null = null;

  private _isCurrentNotebook(panel: NotebookPanel, selection: number): boolean {
    return (
      !this._isDisposed &&
      !panel.isDisposed &&
      !panel.context.isDisposed &&
      this._notebookSelection === selection &&
      this._env.tracker.currentWidget === panel
    );
  }

  private _unwatchNotebook(): void {
    this._watchedPanel?.context.pathChanged.disconnect(
      this._onNotebookChanged,
      this
    );
    this._watchedModel?.contentChanged.disconnect(
      this._onNotebookContent,
      this
    );
    this._watchedPanel = null;
    this._watchedModel = null;
    this._watchedSources = null;
  }

  private _watchNotebook(): void {
    this._unwatchNotebook();
    const panel = this._env.tracker.currentWidget;
    const selection = ++this._notebookSelection;
    if (!panel || panel.isDisposed) {
      return;
    }
    // A restored widget can become current before its saved model is populated.
    const watch = () => {
      if (!this._isCurrentNotebook(panel, selection)) {
        return;
      }
      this._watchedPanel = panel;
      this._watchedModel = panel.context.model;
      this._watchedSources = this._sampleSources(panel);
      panel.context.pathChanged.connect(this._onNotebookChanged, this);
      this._watchedModel.contentChanged.connect(this._onNotebookContent, this);
    };
    if (panel.context.isReady) {
      watch();
    } else {
      void panel.context.ready.then(
        () => {
          if (this._isCurrentNotebook(panel, selection)) {
            watch();
            this._changed.emit();
          }
        },
        () => {
          // The document manager reports load failures.
        }
      );
    }
  }

  private _sampleSources(panel: NotebookPanel): string {
    const path = panel.context.path;
    const model = panel.context.model;
    const match = matchExampleProposal(path, []);
    if (match.kind === 'wrong-notebook') {
      return path;
    }
    const target = match.kind === 'ready' ? match.candidate : match;
    const ids = [target.cellId, ...target.prerequisiteCellIds];
    // Output and metadata changes also emit contentChanged. Only changes to
    // the current sample's source or identity invalidate guide state.
    return JSON.stringify([
      path,
      ...ids.map(id => {
        const index = findCellIndexById(model, id);
        const cell = index < 0 ? null : model.cells.get(index);
        return cell && [cell.type, cell.sharedModel.getSource()];
      })
    ]);
  }

  private _onNotebookContent = (): void => {
    const panel = this._watchedPanel;
    if (!panel || !this._isCurrentNotebook(panel, this._notebookSelection)) {
      return;
    }
    const sources = this._sampleSources(panel);
    if (sources === this._watchedSources) {
      return;
    }
    this._watchedSources = sources;
    this._sourceRevision++;
    if (this._state.phase === 'accepted' || this._state.phase === 'executed') {
      this._update({
        phase: 'idle',
        targetCellId: null,
        message: null,
        detail: null,
        errorCode: null,
        outputPreview: null,
        executionCount: null
      });
    } else {
      this._changed.emit();
    }
  };

  private _findOpenNotebook(path: string): NotebookPanel | null {
    let found: NotebookPanel | null = null;
    this._env.tracker.forEach(panel => {
      if (!panel.isDisposed && panel.context.path === path) {
        found = panel;
      }
    });
    return found;
  }

  private _onNotebookChanged = (): void => {
    if (this._isDisposed) {
      return;
    }
    this._watchNotebook();
    this._stagingTarget = null;
    if (!this._syncPendingProposal()) {
      this._update({
        phase: 'idle',
        notebookPath: this._env.tracker.currentWidget?.context.path ?? null,
        activeProposalId: null,
        targetCellId: null,
        title: null,
        message: null,
        detail: null,
        errorCode: null,
        denyReason: null,
        outputPreview: null,
        executionCount: null
      });
    }
  };

  private _onProposeChanged = (): void => {
    if (this._isDisposed) {
      return;
    }
    const activeId = this._state.activeProposalId;
    const panel = this._env.tracker.currentWidget;
    const activeLeft =
      this._state.phase === 'pending' &&
      activeId !== null &&
      !this._propose.pending.some(p => p.id === activeId);
    if (!this._syncPendingProposal()) {
      this._changed.emit();
    }
    if (
      activeLeft &&
      panel &&
      !panel.isDisposed &&
      this._shouldRestoreFocusFromProposal(panel)
    ) {
      this._focusNextAction(panel);
    }
  };

  private _shouldRestoreFocusFromProposal(panel: NotebookPanel): boolean {
    if (typeof document === 'undefined') {
      return false;
    }
    const active = document.activeElement;
    if (!active || active === document.body) {
      return true;
    }
    if (typeof (active as HTMLElement).closest === 'function') {
      const banner = (active as HTMLElement).closest('.jp-webmcp-proposal');
      if (banner) {
        return (
          !panel.node ||
          typeof panel.node.contains !== 'function' ||
          panel.node.contains(banner)
        );
      }
      return false;
    }
    const proposal = panel.node?.querySelector<HTMLElement>(
      '.jp-webmcp-proposal'
    );
    return Boolean(
      proposal &&
        typeof proposal.contains === 'function' &&
        proposal.contains(active)
    );
  }

  private _focusNextAction(panel: NotebookPanel): boolean {
    const candidates: Array<HTMLElement | null> = [
      panel.node?.querySelector<HTMLElement>(
        '.jp-webmcp-ribbon-actions .jp-webmcp-btn-primary'
      ) ?? null,
      typeof document !== 'undefined'
        ? document.querySelector<HTMLElement>('.jp-webmcp-walkthrough-primary')
        : null,
      panel.node?.querySelector<HTMLElement>('.jp-webmcp-ribbon-show') ?? null
    ];
    for (const candidate of candidates) {
      if (isVisibleActionElement(candidate)) {
        candidate.focus({ preventScroll: true });
        return true;
      }
    }
    return false;
  }

  private _syncPendingProposal(cellNode?: HTMLElement): boolean {
    const panel = this._env.tracker.currentWidget;
    if (!panel || panel.isDisposed) {
      return false;
    }
    const targetPath = this._stagingTarget?.notebookPath ?? panel.context.path;
    const pendingExample = this._propose.pending.find(
      p => p.notebookPath === targetPath && p.origin === 'example'
    );
    if (!pendingExample) {
      return false;
    }
    const alreadySynced =
      this._state.phase === 'pending' &&
      this._state.activeProposalId === pendingExample.id;
    if (alreadySynced) {
      return false;
    }
    const title = this._stagingTarget?.title ?? this._state.title;
    this._stagingTarget = null;
    this._update({
      phase: 'pending',
      activeProposalId: pendingExample.id,
      targetCellId: pendingExample.cellId,
      notebookPath: pendingExample.notebookPath,
      title,
      message: `Example proposal staged inline below ${pendingExample.cellId}.`,
      detail:
        'Review the highlighted change. Accept to apply it, or deny to keep your code.',
      errorCode: null,
      denyReason: null
    });

    const selection = this._notebookSelection;
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        if (
          !this._isCurrentNotebook(panel, selection) ||
          this._state.activeProposalId !== pendingExample.id
        ) {
          return;
        }
        const root = cellNode ?? panel.node;
        const banner = root.querySelector<HTMLElement>(
          '.jp-webmcp-proposal-example'
        );
        if (
          banner?.isConnected &&
          typeof banner.scrollIntoView === 'function'
        ) {
          if (!banner.contains(document.activeElement)) {
            banner.focus({ preventScroll: true });
          }
          banner.scrollIntoView({ block: 'center', behavior: 'auto' });
        }
      });
    }
    return true;
  }

  private _update(patch: Partial<IWalkthroughState>): void {
    const panel = this._env.tracker.currentWidget;
    const selection = this._notebookSelection;
    const decided =
      this._state.phase === 'pending' &&
      patch.activeProposalId === null &&
      patch.phase !== 'idle';
    this._state = { ...this._state, ...patch };
    this._changed.emit();
    if (panel && decided) {
      // Removing the focused inline banner sends keyboard focus to the body.
      // Return to the next action synchronously without stealing focus from a live editor.
      if (this._shouldRestoreFocusFromProposal(panel)) {
        this._focusNextAction(panel);
      }
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          if (
            !this._isCurrentNotebook(panel, selection) ||
            this._state.activeProposalId ||
            document.activeElement !== document.body
          ) {
            return;
          }
          this._focusNextAction(panel);
        });
      }
    }
  }

  private _isDisposed = false;
  private _env: IJupyterEnv;
  private _propose: ProposeStore;
  private _onBeforeFocusCell?: () => void;
  private _stagingTarget: {
    notebookPath: string;
    cellId: string;
    title: string;
  } | null = null;
  private _state: IWalkthroughState;
  private _changed = new Signal<WalkthroughController, void>(this);
}
