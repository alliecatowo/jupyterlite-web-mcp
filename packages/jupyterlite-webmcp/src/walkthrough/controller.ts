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
import {
  ExampleProposalMatch,
  IExampleProposalCandidate,
  IWalkthroughCell,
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
  }

  get isDisposed(): boolean {
    return this._isDisposed;
  }

  get changed(): ISignal<WalkthroughController, void> {
    return this._changed;
  }

  get state(): IWalkthroughState {
    return this._state;
  }

  dispose(): void {
    if (this._isDisposed) {
      return;
    }
    this._isDisposed = true;
    this._env.tracker.currentChanged.disconnect(this._onNotebookChanged, this);
    this._propose.changed.disconnect(this._onProposeChanged, this);
    Signal.clearData(this);
  }

  /** Inspects the currently focused notebook for a deterministic proposal match. */
  inspectCurrent(): ExampleProposalMatch {
    const panel = this._env.tracker.currentWidget;
    if (!panel || panel.isDisposed || !panel.context.model) {
      return matchExampleProposal(null, []);
    }
    return matchExampleProposal(panel.context.path, readCells(panel.context.model));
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
      this._env.app.shell.activateById(panel.id);
      this._update({
        phase: 'idle',
        notebookPath: panel.context.path,
        errorCode: null,
        message: 'Sample notebook ready. Stage the example proposal to review the diff inline.',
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
    const cellWidget = await revealCell(panel, index);
    if (cellWidget && !cellWidget.isDisposed && typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        if (cellWidget.isDisposed) {
          return;
        }
        const banner = cellWidget.node.querySelector<HTMLElement>('.jp-webmcp-proposal');
        if (banner && typeof banner.scrollIntoView === 'function') {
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
  async stageExampleProposal(options: { useFollowUp?: boolean } = {}): Promise<void> {
    let panel = this._env.tracker.currentWidget;
    if (!panel || panel.isDisposed) {
      panel = await this.openSampleNotebook();
    }
    if (!panel || panel.isDisposed) {
      return;
    }
    await panel.context.ready;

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
    } else if (match.kind === 'already-applied' && options.useFollowUp && match.followUpCandidate) {
      candidate = match.followUpCandidate;
    } else if (match.kind === 'already-applied') {
      this._update({
        phase: 'accepted',
        notebookPath: match.notebookPath,
        targetCellId: match.cellId,
        errorCode: null,
        message: match.message,
        detail: 'Run the cell below to verify the updated conversion rate in Pyodide.'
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

    if (!candidate) {
      return;
    }

    const existing = this._propose.pendingFor({
      notebookPath: panel.context.path,
      cellId: candidate.cellId
    });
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
    const liveSource = cellModel.sharedModel.getSource();
    const expectedSourceHash = hashCellSource(cellModel.type, liveSource);

    // Explicit human click on the walkthrough CTA turns Propose mode on so the
    // UI accurately reflects that edits wait for inline Accept/Deny.
    if (this._propose.mode !== 'propose') {
      this._propose.setMode('propose');
    }

    this._onBeforeFocusCell?.();
    const revealedCell = await revealCell(panel, index);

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
      if (this._isDisposed) {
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
          message: 'Proposal accepted and applied through updateCell.',
          detail: 'Run the cell in Pyodide now to verify the updated conversion rate.'
        });
      }
    } catch (err) {
      if (this._isDisposed) {
        return;
      }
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

  /**
   * Executes the prerequisite setup cells (if not yet executed in this kernel
   * session) and the target cell on the real browser-local Pyodide kernel.
   */
  async runVerifiedCells(): Promise<void> {
    const panel = this._env.tracker.currentWidget;
    if (!panel || panel.isDisposed) {
      this._update({
        phase: 'error',
        errorCode: 'NO_ACTIVE_NOTEBOOK',
        message: 'Open customer-analysis.ipynb first to run the walkthrough cell.',
        detail: null
      });
      return;
    }

    await panel.context.ready;
    const match = this.inspectCurrent();
    let targetCellId = this._state.targetCellId ?? 'conversion-rate';
    let prerequisiteCellIds: string[] = [];

    if (match.kind === 'ready') {
      targetCellId = match.candidate.cellId;
      prerequisiteCellIds = match.candidate.prerequisiteCellIds;
    } else if (match.kind === 'already-applied' || match.kind === 'customized') {
      targetCellId = match.cellId;
      prerequisiteCellIds = match.prerequisiteCellIds;
    }

    const model = panel.context.model;
    const targetIndex = findCellIndexById(model, targetCellId);
    if (targetIndex === -1) {
      this._update({
        phase: 'error',
        errorCode: 'CELL_NOT_FOUND',
        message: `Cell "${targetCellId}" is not in this notebook.`,
        detail: null
      });
      return;
    }

    this._update({
      phase: 'running',
      notebookPath: panel.context.path,
      targetCellId,
      errorCode: null,
      message: 'Starting Pyodide and running setup + conversion-rate…',
      detail: 'First execution downloads Python packages once inside this browser tab.'
    });

    try {
      await panel.sessionContext.ready;
    } catch (err) {
      this._update({
        phase: 'error',
        errorCode: 'KERNEL_UNAVAILABLE',
        message: 'In-browser Python kernel failed to start.',
        detail:
          (err instanceof Error ? err.message : String(err)) +
          ' You can still inspect code, edit cells, review diffs, and export .ipynb files.'
      });
      return;
    }

    if (!panel.sessionContext.session?.kernel) {
      this._update({
        phase: 'error',
        errorCode: 'KERNEL_UNAVAILABLE',
        message: 'No Python kernel is attached to this notebook.',
        detail:
          'You can still edit cells, inspect proposals, and save standard .ipynb files locally.'
      });
      return;
    }

    const runQueue: string[] = [];
    for (const prereqId of prerequisiteCellIds) {
      const idx = findCellIndexById(model, prereqId);
      if (idx === -1) {
        continue;
      }
      const cell = model.cells.get(idx);
      if (cell.type === 'code' && (cell as ICodeCellModel).executionCount === null) {
        runQueue.push(prereqId);
      }
    }
    runQueue.push(targetCellId);

    this._onBeforeFocusCell?.();

    for (const id of runQueue) {
      if (this._isDisposed || panel.isDisposed) {
        return;
      }
      const idx = findCellIndexById(model, id);
      if (idx === -1) {
        continue;
      }
      const widget = await revealCell(panel, idx);
      if (!widget || !(widget instanceof CodeCell)) {
        continue;
      }
      try {
        await CodeCell.execute(widget, panel.sessionContext, {
          deletedCells: model.deletedCells,
          recordTiming: true
        });
      } catch (err) {
        this._update({
          phase: 'error',
          errorCode: 'EXECUTION_ERROR',
          message: `Execution failed while running "${id}".`,
          detail: err instanceof Error ? err.message : String(err)
        });
        return;
      }

      const codeModel = widget.model as ICodeCellModel;
      const errOut = firstErrorOutput(rawOutputs(codeModel));
      if (errOut) {
        this._update({
          phase: 'error',
          errorCode: errOut.ename,
          targetCellId: id,
          executionCount: codeModel.executionCount ?? null,
          outputPreview: summarizeOutputs(rawOutputs(codeModel)),
          message: `Cell "${id}" raised ${errOut.ename}.`,
          detail: errOut.evalue || 'See the traceback output inside the notebook cell.'
        });
        return;
      }
    }

    const finalIdx = findCellIndexById(model, targetCellId);
    if (finalIdx !== -1) {
      await revealCell(panel, finalIdx);
      const finalCell = model.cells.get(finalIdx) as ICodeCellModel;
      const outputs = rawOutputs(finalCell);
      const summary = summarizeOutputs(outputs);
      this._update({
        phase: 'executed',
        notebookPath: panel.context.path,
        targetCellId,
        errorCode: null,
        executionCount: finalCell.executionCount ?? null,
        outputPreview: summary,
        message: 'Ran in browser-local Pyodide.',
        detail:
          finalCell.executionCount !== null
            ? `Verified locally in In [${finalCell.executionCount}].`
            : 'Verified locally in Pyodide.'
      });
    }
  }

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
    this._changed.emit();
  };

  private _onProposeChanged = (): void => {
    if (this._isDisposed) {
      return;
    }
    if (!this._syncPendingProposal()) {
      this._changed.emit();
    }
  };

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
        'Inspect the -/+ diff below the cell. Try denying with a reason, editing the cell to test STALE_CELL, or clicking Accept.',
      errorCode: null,
      denyReason: null
    });

    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        if (this._isDisposed || panel.isDisposed) {
          return;
        }
        const root = cellNode ?? panel.node;
        const banner = root.querySelector<HTMLElement>('.jp-webmcp-proposal');
        if (banner && typeof banner.scrollIntoView === 'function') {
          banner.scrollIntoView({ block: 'center', behavior: 'auto' });
        }
      });
    }
    return true;
  }

  private _update(patch: Partial<IWalkthroughState>): void {
    this._state = { ...this._state, ...patch };
    this._changed.emit();
  }

  private _isDisposed = false;
  private _env: IJupyterEnv;
  private _propose: ProposeStore;
  private _onBeforeFocusCell?: () => void;
  private _stagingTarget: { notebookPath: string; cellId: string; title: string } | null = null;
  private _state: IWalkthroughState;
  private _changed = new Signal<WalkthroughController, void>(this);
}
