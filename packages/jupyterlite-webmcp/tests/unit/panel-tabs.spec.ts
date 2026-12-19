/**
 * `src/ui/panel.tsx` pulls in JupyterLab ESM packages and the section
 * components at import time; none are touched by `nextTab`, so stub them.
 */
jest.mock('@jupyterlab/application', () => ({}));
jest.mock('@jupyterlab/notebook', () => ({}));
jest.mock('@jupyterlab/ui-components', () => ({
  LabIcon: class {},
  ReactWidget: class {}
}));
jest.mock('@lumino/signaling', () => ({ Signal: {} }));
jest.mock('../../src/access/overview', () => ({}));
jest.mock('../../src/access/panel', () => ({}));
jest.mock('../../src/activity/model', () => ({}));
jest.mock('../../src/activity/panel', () => ({}));
jest.mock('../../src/propose/store', () => ({}));
jest.mock('../../src/review/panel', () => ({}));
jest.mock('../../src/review/storage', () => ({}));

import { nextTab } from '../../src/ui/panel';

describe('nextTab', () => {
  it('moves right and wraps', () => {
    expect(nextTab('activity', 'ArrowRight')).toBe('comments');
    expect(nextTab('comments', 'ArrowRight')).toBe('access');
    expect(nextTab('access', 'ArrowRight')).toBe('activity');
  });

  it('moves left and wraps', () => {
    expect(nextTab('access', 'ArrowLeft')).toBe('comments');
    expect(nextTab('activity', 'ArrowLeft')).toBe('access');
  });

  it('jumps with Home and End', () => {
    expect(nextTab('comments', 'Home')).toBe('activity');
    expect(nextTab('comments', 'End')).toBe('access');
  });

  it('ignores other keys', () => {
    expect(nextTab('activity', 'Enter')).toBeNull();
    expect(nextTab('activity', 'ArrowDown')).toBeNull();
  });
});
