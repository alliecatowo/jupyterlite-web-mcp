/**
 * The proposal banner shows a bounded preview of each side of a diff (see
 * `LIMITS.MAX_CELL_SOURCE_BYTES`), but Accept writes the full proposed source
 * (up to `LIMITS.MAX_CELL_SOURCE_WRITE_BYTES`). A reviewer must be told when
 * what they can see is not everything they are approving. Pure so it can be
 * unit-tested under plain Node.
 */
import { LIMITS } from '../limits';
import { utf8Length } from '../utf8';

function kib(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * Returns a plain-language notice when either side of the proposal is longer
 * than the preview bound, otherwise `null`.
 */
export function previewTruncationNotice(
  before: string,
  after: string,
  previewBytes: number = LIMITS.MAX_CELL_SOURCE_BYTES
): string | null {
  const beforeBytes = utf8Length(before);
  const afterBytes = utf8Length(after);
  if (beforeBytes <= previewBytes && afterBytes <= previewBytes) {
    return null;
  }
  return (
    `Preview shows only the first ${kib(previewBytes)} of each side. ` +
    `Accept applies the full ${kib(afterBytes)} replacement ` +
    `(current cell: ${kib(beforeBytes)}). Deny if you have not reviewed the rest.`
  );
}
