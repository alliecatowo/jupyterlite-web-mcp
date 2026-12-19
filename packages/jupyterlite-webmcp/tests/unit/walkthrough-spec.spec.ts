import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  isSampleCode,
  isWalkthroughRequested,
  matchExampleProposal,
  SAMPLE_NOTEBOOK_PATH
} from '../../src/walkthrough/spec';

const BASELINE_CONVERSION_SOURCE = [
  'converted = working["converted"].sum()',
  '',
  '# Conversion against the funnel baseline',
  'conversion_rate = converted / visitors',
  '',
  'print(f"converted: {converted}")',
  'print(f"conversion rate: {conversion_rate:.1%}")'
].join('\n');

describe('matchExampleProposal', () => {
  it('matches customer-analysis.ipynb and patches only the denominator expression', () => {
    const withHumanNote = `# human note kept intact\n${BASELINE_CONVERSION_SOURCE}\n# trailing note`;
    const match = matchExampleProposal('customer-analysis.ipynb', [
      { id: 'conversion-rate', type: 'code', source: withHumanNote }
    ]);

    expect(match.kind).toBe('ready');
    if (match.kind !== 'ready') {
      return;
    }
    expect(match.candidate.cellId).toBe('conversion-rate');
    expect(match.candidate.variant).toBe('primary-fix');
    expect(match.candidate.before).toBe(withHumanNote);
    expect(match.candidate.after).toContain('# human note kept intact');
    expect(match.candidate.after).toContain('# trailing note');
    expect(match.candidate.after).toContain(
      'conversion_rate = converted / eligible_sessions'
    );
    expect(match.candidate.after).not.toContain('converted / visitors');
    expect(match.candidate.prerequisiteCellIds).toEqual([
      'load-data',
      'funnel-def',
      'working-filter'
    ]);
  });

  const original = 'conversion_rate = converted / visitors';
  it.each([
    '# ' + original,
    'previous_' + original,
    original + '_total',
    original + ' * 100',
    original + ' if visitors else 0',
    'conversion_rate = converted / eligible_sessions ** 2',
    'print("' + original + '")',
    'doc = ' + "'''\n" + original + "\n'''",
    'if enabled:\n  ' + original,
    original + '\nconversion_rate = 0.42',
    original + '\nconversion_rate *= 100'
  ])('preserves ambiguous or custom formulas: %s', source => {
    expect(
      matchExampleProposal(SAMPLE_NOTEBOOK_PATH, [
        { id: 'conversion-rate', type: 'code', source }
      ]).kind
    ).toBe('customized');
  });

  it('patches only the assignment even with identical text in a comment and a string', () => {
    const prefix = '# ' + original + '\nprint("' + original + '")\n';
    const match = matchExampleProposal(SAMPLE_NOTEBOOK_PATH, [
      {
        id: 'conversion-rate',
        type: 'code',
        source: prefix + original + ' # note'
      }
    ]);
    expect(match).toMatchObject({
      kind: 'ready',
      candidate: {
        after: prefix + 'conversion_rate = converted / eligible_sessions # note'
      }
    });
  });

  it('leaves a custom engaged-account formula alone', () => {
    const source =
      '# converted = df["converted"].sum()\nconverted = df["converted"].sum() + 1';
    expect(
      matchExampleProposal('needs-review.ipynb', [
        { id: 'conversion-rate', type: 'code', source }
      ]).kind
    ).toBe('customized');
  });

  it('reports already-applied with an optional zero-guard follow-up after the primary fix lands', () => {
    const fixedSource = BASELINE_CONVERSION_SOURCE.replace(
      'conversion_rate = converted / visitors',
      'conversion_rate = converted / eligible_sessions'
    );
    const match = matchExampleProposal('folder/customer-analysis.ipynb', [
      { id: 'conversion-rate', type: 'code', source: fixedSource }
    ]);

    expect(match.kind).toBe('already-applied');
    if (match.kind !== 'already-applied') {
      return;
    }
    expect(match.followUpCandidate).toBeDefined();
    expect(match.followUpCandidate?.variant).toBe('zero-guard');
    expect(match.followUpCandidate?.after).toContain(
      'conversion_rate = converted / eligible_sessions if eligible_sessions else 0.0'
    );
  });

  it('reports already-applied without another follow-up once the zero-guard is present', () => {
    const guardedSource = BASELINE_CONVERSION_SOURCE.replace(
      'conversion_rate = converted / visitors',
      'conversion_rate = converted / eligible_sessions if eligible_sessions else 0.0'
    );
    const match = matchExampleProposal('customer-analysis.ipynb', [
      { id: 'conversion-rate', type: 'code', source: guardedSource }
    ]);

    expect(match.kind).toBe('already-applied');
    if (match.kind !== 'already-applied') {
      return;
    }
    expect(match.followUpCandidate).toBeUndefined();
  });

  it('returns customized and refuses to clobber a human-rewritten formula', () => {
    const match = matchExampleProposal('customer-analysis.ipynb', [
      { id: 'conversion-rate', type: 'code', source: 'conversion_rate = 0.42' }
    ]);
    expect(match.kind).toBe('customized');
  });

  it('returns customized when conversion-rate was deleted or converted to markdown', () => {
    const missing = matchExampleProposal('customer-analysis.ipynb', [
      { id: 'load-data', type: 'code', source: 'x = 1' }
    ]);
    expect(missing.kind).toBe('customized');

    const markdown = matchExampleProposal('customer-analysis.ipynb', [
      {
        id: 'conversion-rate',
        type: 'markdown',
        source: BASELINE_CONVERSION_SOURCE
      }
    ]);
    expect(markdown.kind).toBe('customized');
  });

  it('matches needs-review.ipynb and patches the engaged-account numerator', () => {
    const match = matchExampleProposal('needs-review.ipynb', [
      {
        id: 'conversion-rate',
        type: 'code',
        source:
          'converted = df["converted"].sum()\nconversion_rate = converted / len(active_customers)'
      }
    ]);
    expect(match.kind).toBe('ready');
    if (match.kind !== 'ready') {
      return;
    }
    expect(match.candidate.after).toContain(
      'converted = active_customers["converted"].sum()'
    );
    expect(match.candidate.prerequisiteCellIds).toEqual([
      'load-data',
      'clean',
      'active-users'
    ]);
  });

  it('returns wrong-notebook for scratch or missing notebook paths', () => {
    const scratch = matchExampleProposal('scratch.ipynb', []);
    expect(scratch).toEqual({
      kind: 'wrong-notebook',
      currentPath: 'scratch.ipynb',
      samplePath: SAMPLE_NOTEBOOK_PATH
    });

    const none = matchExampleProposal(null, []);
    expect(none).toEqual({
      kind: 'wrong-notebook',
      currentPath: null,
      samplePath: SAMPLE_NOTEBOOK_PATH
    });
  });
});

describe('isWalkthroughRequested', () => {
  it('recognizes 1 and true query parameter values', () => {
    expect(isWalkthroughRequested('?webmcp_walkthrough=1')).toBe(true);
    expect(
      isWalkthroughRequested(
        '?path=customer-analysis.ipynb&webmcp_walkthrough=1'
      )
    ).toBe(true);
    expect(isWalkthroughRequested('?webmcp_walkthrough=true')).toBe(true);
  });

  it('returns false when omitted or set to another value', () => {
    expect(isWalkthroughRequested('')).toBe(false);
    expect(isWalkthroughRequested('?path=customer-analysis.ipynb')).toBe(false);
    expect(isWalkthroughRequested('?webmcp_walkthrough=0')).toBe(false);
    expect(isWalkthroughRequested('?webmcp_walkthrough=false')).toBe(false);
  });
});

describe('guided execution', () => {
  it.each(['customer-analysis.ipynb', 'needs-review.ipynb'])(
    'tracks the bundled code in %s and refuses changed setup',
    path => {
      const notebook = JSON.parse(
        readFileSync(resolve(__dirname, '../../../../content', path), 'utf8')
      );
      const cells = notebook.cells.map(
        (cell: { id: string; cell_type: string; source: string[] }) => ({
          id: cell.id,
          type: cell.cell_type,
          source: cell.source.join('')
        })
      );
      const match = matchExampleProposal(path, cells);
      expect(match.kind).toBe('ready');
      if (match.kind !== 'ready') {
        return;
      }
      for (const id of match.candidate.prerequisiteCellIds) {
        const cell = cells.find((c: { id: string }) => c.id === id);
        expect(isSampleCode(path, cell)).toBe(true);
        expect(
          isSampleCode(path, { ...cell, source: cell.source + '\nprint(42)' })
        ).toBe(false);
        expect(isSampleCode(path, { ...cell, type: 'markdown' })).toBe(false);
      }
      const target = {
        id: match.candidate.cellId,
        type: 'code',
        source: match.candidate.after
      };
      expect(isSampleCode(path, target)).toBe(true);
      expect(
        isSampleCode(path, { ...target, source: target.source + '\nprint(42)' })
      ).toBe(false);
    }
  );
});
