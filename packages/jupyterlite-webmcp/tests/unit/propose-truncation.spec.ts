import { LIMITS } from '../../src/limits';
import { previewTruncationNotice } from '../../src/propose/truncation';

describe('previewTruncationNotice', () => {
  it('is silent when both sides fit the preview', () => {
    expect(previewTruncationNotice('a = 1', 'a = 2')).toBeNull();
    const exact = 'x'.repeat(LIMITS.MAX_CELL_SOURCE_BYTES);
    expect(previewTruncationNotice(exact, exact)).toBeNull();
  });

  it('warns when the proposed side is longer than the preview', () => {
    const after = 'y'.repeat(LIMITS.MAX_CELL_SOURCE_BYTES + 1);
    const notice = previewTruncationNotice('a = 1', after);
    expect(notice).not.toBeNull();
    expect(notice).toMatch(/Preview shows only the first 25 KB/);
    expect(notice).toMatch(/Accept applies the full 25 KB/);
  });

  it('warns when only the current cell is longer than the preview', () => {
    const before = 'z'.repeat(LIMITS.MAX_CELL_SOURCE_BYTES * 4);
    expect(previewTruncationNotice(before, 'short')).toMatch(
      /current cell: 100 KB/
    );
  });

  it('counts UTF-8 bytes, not characters', () => {
    // 3-byte characters: 9000 of them is 27 000 bytes, over the 25 600 bound.
    const wide = '€'.repeat(9000);
    expect(previewTruncationNotice('a', wide)).not.toBeNull();
    expect(previewTruncationNotice('a', '€'.repeat(100))).toBeNull();
  });
});
