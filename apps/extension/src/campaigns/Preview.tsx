import { useState } from 'react';
import type { CampaignResult } from '@assistant/contracts';
import { downloadCsv, report, outcomes, type PreviewRow } from './mapping.js';

function success(result: CampaignResult | undefined) {
  return result === 'ACCEPTED' || result === 'WEB_SENT';
}

export function Preview({
  rows,
  results,
  current,
  edit,
  exclude,
  filename,
}: {
  rows: PreviewRow[];
  results: ReadonlyMap<number, CampaignResult>;
  current: number | null;
  edit: boolean;
  exclude: (row: number) => void;
  filename: string;
}) {
  const [cursor, setCursor] = useState(0);
  const [filter, setFilter] = useState<'all' | 'issues'>('all');
  const list =
    filter === 'all'
      ? rows
      : rows.filter(
          (r) =>
            Boolean(r.problem) ||
            (results.has(r.row) && !success(results.get(r.row))),
        );
  const pages = Math.ceil(list.length / 10);
  const page = Math.max(0, Math.min(pages - 1, cursor));
  return (
    <div>
      <div className="cmp-line">
        <div className="cmp-tabs">
          <button
            aria-pressed={filter === 'all'}
            onClick={() => {
              setFilter('all');
              setCursor(0);
            }}
          >
            All rows
          </button>
          <button
            aria-pressed={filter === 'issues'}
            onClick={() => {
              setFilter('issues');
              setCursor(0);
            }}
          >
            Needs review
          </button>
        </div>
        <button
          type="button"
          className="text-button"
          disabled={current !== null}
          onClick={() =>
            downloadCsv(
              (filename.trim().replace(/[^a-z0-9_-]/gi, '-') || 'campaign') +
                '-report.csv',
              report(rows, results),
            )
          }
        >
          Download report ↓
        </button>
      </div>
      {!list.length && <p>There are no issues to review.</p>}
      {list.slice(page * 10, page * 10 + 10).map((item) => {
        const result = results.get(item.row);
        const working = current === item.row;
        const status = result
          ? outcomes[result]
          : item.problem || (working ? 'Sending…' : edit ? 'Ready' : 'Pending');
        return (
          <div className="cmp-row" key={item.row}>
            <div className="cmp-line">
              <div className="cmp-recipient">
                {edit && (!item.problem || item.problem === 'Excluded') && (
                  <input
                    type="checkbox"
                    aria-label={'Include row ' + item.row}
                    checked={item.problem !== 'Excluded'}
                    onChange={() => exclude(item.row)}
                  />
                )}
                <small>#{item.row}</small>
                <strong>{item.phone || 'Missing number'}</strong>
              </div>
              <span
                className={
                  'cmp-tag ' +
                  (success(result) || (!item.problem && !result && edit)
                    ? 'good'
                    : item.problem || result
                      ? 'bad'
                      : '')
                }
              >
                {status}
              </span>
            </div>
            {item.text && (
              <p className="cmp-bubble" dir="auto">
                {item.text}
              </p>
            )}
            {result === 'WEB_PAUSED' && (
              <p>
                Replio skipped this chat because auto-reply is paused. It left
                the message box untouched. Other eligible rows can continue.
              </p>
            )}
            {result === 'WEB_NO_NUMBER' && (
              <p>
                Skipped after retrying verification. WhatsApp did not show a
                usable number for this contact. Other eligible rows can
                continue.
              </p>
            )}
            {result === 'WEB_UNVERIFIED' && (
              <p>
                Skipped. Replio could not match the open chat to the full number
                in this row.
              </p>
            )}
          </div>
        );
      })}
      {pages > 1 && (
        <div className="cmp-line cmp-pagination">
          <button
            className="text-button"
            disabled={page === 0}
            onClick={() => setCursor(page - 1)}
          >
            ← Previous
          </button>
          <small>
            Page {page + 1} of {pages}
          </small>
          <button
            className="text-button"
            disabled={page >= pages - 1}
            onClick={() => setCursor(page + 1)}
          >
            Next →
          </button>
        </div>
      )}
    </div>
  );
}
