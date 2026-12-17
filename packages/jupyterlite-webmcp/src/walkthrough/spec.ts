/**
 * Pure, deterministic specification for the browser-only, no-key example
 * proposal walkthrough. Kept free of `@jupyterlab/*` imports so it can be
 * unit-tested directly under plain Node/Jest.
 *
 * Every candidate patches only the targeted expression inside the live cell
 * source, preserving any comments, edits, or print statements the human added
 * elsewhere in the cell. If the human already rewrote the expression itself,
 * matching returns `'customized'` and never overwrites their work.
 */

import { parser } from '@lezer/python';

/** Default walkthrough sample notebook bundled in `content/`. */
export const SAMPLE_NOTEBOOK_PATH = 'customer-analysis.ipynb';

/** Query parameter set by the static landing page walkthrough CTA. */
export const WALKTHROUGH_QUERY_PARAM = 'webmcp_walkthrough';

/** Minimal read-only shape of a live notebook cell needed for matching. */
export interface IWalkthroughCell {
  readonly id: string;
  readonly type: string;
  readonly source: string;
}

/** A concrete deterministic cell edit ready to pass to `proposeUpdateCell`. */
export interface IExampleProposalCandidate {
  /** Workspace-relative notebook path being targeted. */
  notebookPath: string;
  /** Stable nbformat cell id to patch. */
  cellId: string;
  /** Short human-readable title for the proposal step. */
  title: string;
  /** Plain-language rationale shown inside the inline review banner. */
  summary: string;
  /** Exact live cell source before the change. */
  before: string;
  /** Deterministic proposed cell source, preserving surrounding human edits. */
  after: string;
  /** Code cell ids that should have run before executing `cellId`. */
  prerequisiteCellIds: string[];
  /** Primary funnel fix or optional follow-up zero-division guard. */
  variant: 'primary-fix' | 'zero-guard';
}

/** Result of inspecting the currently active notebook for an example proposal. */
export type ExampleProposalMatch =
  | {
      kind: 'ready';
      candidate: IExampleProposalCandidate;
    }
  | {
      kind: 'already-applied';
      notebookPath: string;
      cellId: string;
      prerequisiteCellIds: string[];
      message: string;
      followUpCandidate?: IExampleProposalCandidate;
    }
  | {
      kind: 'customized';
      notebookPath: string;
      cellId: string;
      prerequisiteCellIds: string[];
      message: string;
    }
  | {
      kind: 'wrong-notebook';
      currentPath: string | null;
      samplePath: string;
    };

const CUSTOMER_BUG = 'conversion_rate = converted / visitors';
const CUSTOMER_FIXED = 'conversion_rate = converted / eligible_sessions';
const CUSTOMER_GUARDED =
  'conversion_rate = converted / eligible_sessions if eligible_sessions else 0.0';

const NEEDS_REVIEW_BUG = 'converted = df["converted"].sum()';
const NEEDS_REVIEW_FIXED = 'converted = active_customers["converted"].sum()';

// Match a single top-level Python assignment. Identical text in comments,
// literals, nested scopes and longer expressions must never be patched.
function assignment(source: string, name: string) {
  const tree = parser.parse(source);
  const writes: { from: number; to: number; topLevel: boolean }[] = [];
  let invalid = false;
  tree.iterate({
    enter(node) {
      if (node.type.isError) {
        invalid = true;
      }
      if (node.name !== 'AssignStatement' && node.name !== 'UpdateStatement') {
        return;
      }
      const lhs = node.node.firstChild;
      if (lhs && source.slice(lhs.from, lhs.to) === name) {
        writes.push({
          from: node.from,
          to: node.to,
          topLevel: node.node.parent?.name === 'Script'
        });
      }
    }
  });
  if (invalid || writes.length !== 1 || !writes[0].topLevel) {
    return null;
  }
  const { from, to } = writes[0];
  return {
    text: source.slice(from, to),
    replaceWith: (value: string) =>
      source.slice(0, from) + value + source.slice(to)
  };
}

function basename(path: string): string {
  const parts = path.split('/');
  return parts[parts.length - 1] || path;
}

/**
 * Inspects a live notebook and constructs a deterministic example proposal
 * against its live source without clobbering surrounding human edits.
 */
export function matchExampleProposal(
  notebookPath: string | null,
  cells: readonly IWalkthroughCell[]
): ExampleProposalMatch {
  if (!notebookPath) {
    return {
      kind: 'wrong-notebook',
      currentPath: null,
      samplePath: SAMPLE_NOTEBOOK_PATH
    };
  }

  const name = basename(notebookPath);

  if (name === 'customer-analysis.ipynb') {
    const prerequisiteCellIds = ['load-data', 'funnel-def', 'working-filter'];
    const target = cells.find(
      c => c.id === 'conversion-rate' && c.type === 'code'
    );
    if (!target) {
      return {
        kind: 'customized',
        notebookPath,
        cellId: 'conversion-rate',
        prerequisiteCellIds,
        message:
          'The conversion-rate cell was removed or changed type; your notebook edits were left untouched.'
      };
    }

    const formula = assignment(target.source, 'conversion_rate');
    if (formula?.text === CUSTOMER_BUG) {
      return {
        kind: 'ready',
        candidate: {
          notebookPath,
          cellId: target.id,
          title: 'Fix conversion denominator',
          summary: 'Count only paid sessions in the denominator.',
          before: target.source,
          after: formula.replaceWith(CUSTOMER_FIXED),
          prerequisiteCellIds,
          variant: 'primary-fix'
        }
      };
    }

    if (formula?.text === CUSTOMER_GUARDED) {
      return {
        kind: 'already-applied',
        notebookPath,
        cellId: target.id,
        prerequisiteCellIds,
        message:
          'The eligible_sessions denominator and zero-session guard are already applied. Run the cell to verify the output.'
      };
    }

    if (formula?.text === CUSTOMER_FIXED) {
      return {
        kind: 'already-applied',
        notebookPath,
        cellId: target.id,
        prerequisiteCellIds,
        message:
          'The denominator fix is applied (converted / eligible_sessions). Run the cell to verify the updated 2.9% rate.',
        followUpCandidate: {
          notebookPath,
          cellId: target.id,
          title: 'Guard against zero eligible sessions',
          summary:
            'Return 0.0 instead of ZeroDivisionError if a filtered slice has no eligible sessions.',
          before: target.source,
          after: formula.replaceWith(CUSTOMER_GUARDED),
          prerequisiteCellIds,
          variant: 'zero-guard'
        }
      };
    }

    return {
      kind: 'customized',
      notebookPath,
      cellId: target.id,
      prerequisiteCellIds,
      message:
        'You customized conversion-rate manually, so the local walkthrough will not overwrite your expression.'
    };
  }

  if (name === 'needs-review.ipynb') {
    const prerequisiteCellIds = ['load-data', 'clean', 'active-users'];
    const target = cells.find(
      c => c.id === 'conversion-rate' && c.type === 'code'
    );
    if (!target) {
      return {
        kind: 'customized',
        notebookPath,
        cellId: 'conversion-rate',
        prerequisiteCellIds,
        message:
          'The conversion-rate cell was removed or changed type; your notebook edits were left untouched.'
      };
    }

    const formula = assignment(target.source, 'converted');
    if (formula?.text === NEEDS_REVIEW_BUG) {
      return {
        kind: 'ready',
        candidate: {
          notebookPath,
          cellId: target.id,
          title: 'Match numerator to engaged accounts',
          summary:
            'Count conversions within active_customers so numerator and denominator share the same 10+ session cohort.',
          before: target.source,
          after: formula.replaceWith(NEEDS_REVIEW_FIXED),
          prerequisiteCellIds,
          variant: 'primary-fix'
        }
      };
    }

    if (formula?.text === NEEDS_REVIEW_FIXED) {
      return {
        kind: 'already-applied',
        notebookPath,
        cellId: target.id,
        prerequisiteCellIds,
        message:
          'The engaged-cohort numerator fix is already applied. Run the cell to inspect the corrected conversion rate.'
      };
    }

    return {
      kind: 'customized',
      notebookPath,
      cellId: target.id,
      prerequisiteCellIds,
      message:
        'You customized conversion-rate manually, so the local walkthrough will not overwrite your expression.'
    };
  }

  return {
    kind: 'wrong-notebook',
    currentPath: notebookPath,
    samplePath: SAMPLE_NOTEBOOK_PATH
  };
}

// Guided execution is opt-in and limited to the bundled code. Notebook
// names, cell IDs and saved execution counts alone can't establish that
// the user is about to run the sample. Keep custom code for manual runs.
const sampleSources: Record<string, string> = {
  'load-data': `import pandas as pd
import matplotlib.pyplot as plt

df = pd.read_csv("data/customers.csv")
df.head()`,
  'funnel-def': `# The funnel only counts sessions where checkout was actually shown.
eligible_sessions = df.loc[df["plan"] != "free", "sessions"].sum()
visitors = df["sessions"].sum()

print("visitors:", visitors)
print("eligible_sessions:", eligible_sessions)`,
  'working-filter': `working = df[df["plan"] != "free"].copy()
len(working)`,
  'customer-analysis.ipynb': `converted = working["converted"].sum()

# Conversion against the funnel baseline
conversion_rate = converted / visitors

print(f"converted: {converted}")
print(f"conversion rate: {conversion_rate:.1%}")`,
  clean: `# Filtering out churned accounts so we're looking at the active book.
df.drop(df[df["churned"] == 1].index, inplace=True)
df.reset_index(drop=True, inplace=True)
print(f"{len(df)} active accounts remain")`,
  'active-users': `# Engaged users: accounts with double-digit session counts.
active_customers = df[df["sessions"] >= 10]
print(f"{len(active_customers)} engaged accounts")`,
  'needs-review.ipynb': `converted = df["converted"].sum()
conversion_rate = converted / len(active_customers)

print(f"converted: {converted}")
print(f"conversion rate: {conversion_rate:.1%}")`
};

function executableLines(source: string): string {
  return source
    .split(/\r?\n/)
    .filter(line => line.trim() && !line.trim().startsWith('#'))
    .join('\n');
}

export function isSampleCode(path: string, cell: IWalkthroughCell): boolean {
  if (cell.type !== 'code') {
    return false;
  }
  const target = cell.id === 'conversion-rate';
  const original = sampleSources[target ? basename(path) : cell.id];
  if (typeof original !== 'string') {
    return false;
  }
  const source = executableLines(cell.source);
  if (!target) {
    return source === executableLines(original);
  }
  const fixed = executableLines(original)
    .replace(CUSTOMER_BUG, CUSTOMER_FIXED)
    .replace(NEEDS_REVIEW_BUG, NEEDS_REVIEW_FIXED);
  return (
    source === fixed ||
    source === fixed.replace(CUSTOMER_FIXED, CUSTOMER_GUARDED)
  );
}

/**
 * Checks whether a URL search string requests the landing-page walkthrough
 * flow (`?webmcp_walkthrough=1` or `true`).
 */
export function isWalkthroughRequested(search: string): boolean {
  try {
    const params = new URLSearchParams(search);
    const value = params.get(WALKTHROUGH_QUERY_PARAM);
    return value === '1' || value === 'true';
  } catch {
    return false;
  }
}
