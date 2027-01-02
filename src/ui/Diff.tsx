import type { DiffLine, FileDiff } from '../adapters/adapter';
import { countOf, sayLines } from './format';

type Changes = Extract<FileDiff, { kind: 'diff' }>;

const SIGN = { same: '', added: '+', removed: '−' };
const NAME = { same: '', added: 'Added', removed: 'Removed' };

/** Git's own name for a folder without files. Stands for a repo that was not there or empty. */
const EMPTY_TREE = '4b825dc';

/** "+12 −3", or only the one that is not 0. */
export function LineCount({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="line-count">
      <span aria-hidden="true">
        {added > 0 && <b className="plus">+{added.toLocaleString('en')}</b>}
        {added > 0 && removed > 0 && ' '}
        {removed > 0 && <b className="minus">−{removed.toLocaleString('en')}</b>}
      </span>
      <span className="unseen">{sayLines(added, removed)}</span>
    </span>
  );
}

/** Unchanged lines left out between two hunks, or null when that can't be told. */
function linesBetween(above: DiffLine[], below: DiffLine[]): number | null {
  for (const side of ['after', 'before'] as const) {
    const last = [...above].reverse().find((l) => l[side] !== null)?.[side];
    const first = below.find((l) => l[side] !== null)?.[side];
    if (last && first) return first - last - 1;
  }
  return null;
}

function Gap({ above, below }: { above: DiffLine[]; below: DiffLine[] }) {
  const n = linesBetween(above, below);
  return (
    <tr className="gap">
      <td colSpan={4}>{n ? `${countOf(n, 'line')} not changed` : 'Lines not changed'}</td>
    </tr>
  );
}

/** A line that was replaced by one that reads the same, so what follows the text changed. */
function hasNewEnding(lines: DiffLine[]): boolean {
  return lines.some((line, i) => {
    if (line.kind !== 'removed' || line.text.endsWith('…')) return false;
    // Its place among the removed lines, and the added line in the same place after those.
    const first = lines
      .slice(0, i)
      .reverse()
      .findIndex((l) => l.kind !== 'removed');
    const start = first < 0 ? 0 : i - first;
    const rest = lines.slice(i).findIndex((l) => l.kind !== 'removed');
    const other = rest < 0 ? undefined : lines[i + rest + (i - start)];
    return other?.kind === 'added' && other.text === line.text;
  });
}

/** Added and removed lines, with a few unchanged ones around them. */
export function Diff({ diff }: { diff: Changes }) {
  const { hunks } = diff;
  const lines = hunks.flat();
  // Cut short can also mean that only some long lines were.
  const isLeftOut = lines.filter((l) => l.kind !== 'same').length < diff.added + diff.removed;
  let highest = 0;
  for (const line of lines) highest = Math.max(highest, line.before ?? 0, line.after ?? 0);
  const digits = `${String(highest).length + 1}ch`;

  return (
    <>
      {diff.truncated && (
        <p className="cut">
          {isLeftOut
            ? 'Too long to show in full. The counts include the rest.'
            : 'Some lines are too long to show in full.'}
        </p>
      )}
      {hunks.some(hasNewEnding) && (
        <p className="cut">Lines that read the same differ in how they end.</p>
      )}
      {hunks.length === 0 && <p>There are no lines to show.</p>}
      {hunks.length > 0 && (
        <table>
          <colgroup>
            <col style={{ width: digits }} />
            <col style={{ width: digits }} />
            <col className="sign" />
            <col />
          </colgroup>
          <thead className="unseen">
            <tr>
              <th scope="col">Line before</th>
              <th scope="col">Line after</th>
              <th scope="col">Change</th>
              <th scope="col">Text</th>
            </tr>
          </thead>
          {hunks.map((lines, i) => (
            <tbody key={i}>
              {i > 0 && <Gap above={hunks[i - 1]} below={lines} />}
              {lines.map((line, j) => (
                <tr key={j} className={line.kind}>
                  <td>{line.before}</td>
                  <td>{line.after}</td>
                  <td>
                    <span aria-hidden="true">{SIGN[line.kind]}</span>
                    <span className="unseen">{NAME[line.kind]}</span>
                  </td>
                  <td>{line.text}</td>
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      )}
      {isLeftOut && <p>More changes follow that are not shown here.</p>}
    </>
  );
}

/** What the changes are compared with. */
export function Baseline({ base }: { base: string }) {
  return (
    <p className="base">
      {base === EMPTY_TREE ? (
        'This repository had no commits when Atlas started watching, or was not there yet. Everything in it counts as added, also files that were there before.'
      ) : (
        <>
          Compared with commit <code>{base}</code>, the last one when Atlas started watching.
          Includes work that was not committed then.
        </>
      )}
    </p>
  );
}
