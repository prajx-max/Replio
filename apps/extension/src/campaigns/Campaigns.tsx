import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  CampaignCatalog,
  CampaignReview,
  CampaignResult,
} from '@assistant/contracts';
import { campaignCall, verifyRecipient } from '../messaging/campaign.js';
import { businessPreview } from '../messaging/build.js';
import { verificationMessage } from './verification-message.js';
import { useAssistant } from '../ui/use-assistant.js';
import { Brand, Loading } from '../ui/shared.js';
import { Connection } from './Connection.js';
import { Compose } from './Compose.js';
import { Preview } from './Preview.js';
import { readSpreadsheet, type Sheet } from './spreadsheet.js';
import {
  countSkipped,
  initialMapping,
  previewRows,
  downloadCsv,
  needsCountryCode,
} from './mapping.js';
import { Batch, type Progress, describeFailure } from './runner.js';
import './campaigns.css';

export function Campaigns() {
  const { state, error } = useAssistant();
  if (!state) return <Loading error={error} />;
  const settings = state.settings;
  const profile = settings.profiles.find(
    (p) => p.id === settings.activeProfileId,
  );
  if (!profile) return <Loading error="Choose a business profile." />;
  return (
    <main className="campaigns">
      <header className="cmp-bar">
        <Brand />
        <div>
          <span>{profile.name}</span>
          <a href="options.html" target="_blank" rel="noreferrer">
            Business settings ↗
          </a>
        </div>
      </header>
      <Workspace
        key={profile.id}
        profileId={profile.id}
        revision={settings.revision}
        enabled={settings.enabled && profile.replyMode !== 'OFF'}
      />
    </main>
  );
}

const sample =
  '\ufeffName,Mobile Number,Message,Consent,Order\r\nAsha,12025550101,"Hello Asha, your order is ready.",Yes,R-108\r\nSam,12025550102,"Hello Sam, your order is on the way.",Yes,R-109\r\n';

function Workspace({
  profileId,
  revision,
  enabled,
}: {
  profileId: string;
  revision: number;
  enabled: boolean;
}) {
  const [web, setWeb] = useState(false);
  const call = campaignCall(profileId, revision, web);
  const [catalog, setCatalog] = useState<CampaignCatalog | null>(null);
  const [fileName, setFileName] = useState('');
  const [name, setName] = useState('');
  const [book, setBook] = useState<Sheet[]>([]);
  const [tab, setTab] = useState(0);
  const sheet = book[tab];
  const [map, setMap] = useState(() => initialMapping([]));
  const [excluded, setExcluded] = useState(new Set<number>());
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [checking, setChecking] = useState(false);
  const [testResult, setTestResult] = useState('');
  const cancelTest = useRef<(() => void) | null>(null);
  const [review, setReview] = useState<CampaignReview | null>(null);
  const [confirmedRevision, setConfirmedRevision] = useState<number | null>(
    null,
  );
  const consent = confirmedRevision === revision;
  const setConsent = (checked: boolean) => {
    if (businessPreview) setTestResult('');
    setConfirmedRevision(checked ? revision : null);
  };
  const [windowOpen, setWindowOpen] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [delay, setDelay] = useState(1);
  const runner = useRef<Batch | null>(null);
  const pendingWeb = useRef<symbol | null>(null);
  useEffect(() => {
    const close = () => {
      if (businessPreview) cancelTest.current?.();
      pendingWeb.current = null;
      runner.current?.close();
    };
    window.addEventListener('pagehide', close);
    return () => {
      close();
      window.removeEventListener('pagehide', close);
    };
  }, []);
  const rows = useMemo(
    () => (sheet ? previewRows(sheet, map, excluded, web) : []),
    [sheet, map, excluded, web],
  );
  const entries = useMemo(
    () => rows.flatMap((item) => (item.entry ? [item.entry] : [])),
    [rows],
  );
  const localCount = rows.filter(
    (row) => row.problem === needsCountryCode,
  ).length;
  const results =
    progress?.results ??
    new Map<number, CampaignResult>(
      review?.skipped.map((r) => [r.row, r.reason]),
    );
  const reviewSkips = review?.skipped.length ?? 0;
  const ready = entries.length - reviewSkips;
  const processed = results.size - reviewSkips;
  const skippedDuringRun = countSkipped(results) - reviewSkips;
  const accepted = Array.from(results.values()).filter(
    (r) => r === (web ? 'WEB_SENT' : 'ACCEPTED'),
  ).length;
  const locked = Boolean(review) || checking || reading || connecting;
  const done =
    progress?.status === 'Completed' || progress?.status === 'Stopped';
  const recent = map.mode !== 'template';
  function reviewHint() {
    if (!enabled) return 'Enable Replio and select an active reply mode first.';
    if (map.phone < 0) return 'Choose the column containing mobile numbers.';
    if (localCount && !ready)
      return 'Check Number format. Choose India (+91) for Indian mobiles or include the country code in your file.';
    if (!web && !catalog)
      return 'Connect WhatsApp Business to check opt-outs and prior attempts.';
    if (!name.trim()) return 'Enter a campaign name.';
    if (map.mode === 'column' && map.message < 0)
      return 'Choose the column containing the message for each customer.';
    if (!recent && !map.template)
      return 'Select an approved WhatsApp template for first messages.';
    if (!recent && map.variables.includes(-1))
      return 'Match each template field to a spreadsheet column.';
    if (!ready)
      return 'No eligible recipients. Open Needs review to check the rows.';
    if (web)
      return 'Replio skips paused chats, opt-outs and prior attempts on this PC, then sends eligible rows automatically.';
    return 'Review checks opt-outs and prior attempts. It sends no messages.';
  }
  function choose(sheets: Sheet[], index: number) {
    setConsent(false);
    setTab(index);
    setMap(initialMapping(sheets[index]?.headers ?? []));
    setExcluded(new Set());
    setError('');
  }
  async function load(file: File) {
    setConsent(false);
    setReading(true);
    setError('');
    setBook([]);
    setFileName('');
    try {
      const sheets = await readSpreadsheet(file);
      setBook(sheets);
      choose(sheets, 0);
      setFileName(file.name);
      setName(file.name.replace(/\.[^.]+$/, '').slice(0, 80));
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Could not read this file.',
      );
    } finally {
      setReading(false);
    }
  }
  function edit() {
    runner.current?.close();
    runner.current = null;
    setReview(null);
    setConsent(false);
    setWindowOpen(false);
    setProgress(null);
    setError('');
  }
  function selectSender(next: boolean) {
    if (locked || web === next) return;
    edit();
    setWeb(next);
    setMap({ ...map, mode: 'column', template: null, variables: [] });
  }
  async function check() {
    if (web || !catalog || !entries.length || locked) return;
    setChecking(true);
    setError('');
    const response = await call({
      action: 'REVIEW',
      catalogId: catalog.catalogId,
      entries,
    });
    if (response.kind === 'REVIEW') setReview(response.review);
    else setError(describeFailure(response));
    setChecking(false);
  }
  function start() {
    if (
      web ||
      !review ||
      !catalog ||
      !consent ||
      (recent && !windowOpen) ||
      !ready ||
      runner.current ||
      !enabled
    )
      return;
    runner.current = new Batch(call, review, entries, delay, setProgress);
    void runner.current.start();
  }
  const canStartWeb =
    web &&
    enabled &&
    map.mode === 'column' &&
    ready > 0 &&
    !!name.trim() &&
    !locked;
  async function startWeb(testOnly = false) {
    if (testOnly && !businessPreview) return;
    if (!canStartWeb || !consent || pendingWeb.current || runner.current)
      return;
    const token = Symbol();
    pendingWeb.current = token;
    setChecking(true);
    setError('');
    if (businessPreview) setTestResult('');
    const response = await call({ action: 'WEB_REVIEW', entries });
    if (pendingWeb.current !== token) {
      if (response.kind === 'REVIEW')
        void call({ action: 'WEB_END', id: response.review.id });
      return;
    }
    if (businessPreview && testOnly) {
      if (response.kind === 'REVIEW') {
        const { id, skipped } = response.review;
        const excludedRows = new Set(skipped.map((item) => item.row));
        const entry = entries.find((item) => !excludedRows.has(item.row));
        const end = () => void call({ action: 'WEB_END', id });
        if (entry) {
          cancelTest.current = end;
          const result = await verifyRecipient(profileId, revision, id, entry);
          if (pendingWeb.current !== token) return;
          cancelTest.current = null;
          setTestResult(
            'Row ' + entry.row + ' · ' + verificationMessage(result),
          );
        } else {
          end();
          setTestResult(
            'No eligible rows remain after checking opt-outs and prior attempts.',
          );
        }
      } else setError(describeFailure(response, true));
      pendingWeb.current = null;
      setChecking(false);
      return;
    }
    pendingWeb.current = null;
    setChecking(false);
    setConsent(false);
    if (response.kind !== 'REVIEW') {
      setError(describeFailure(response, true));
      return;
    }
    setReview(response.review);
    if (response.review.skipped.length >= entries.length) {
      void call({ action: 'WEB_END', id: response.review.id });
      return;
    }
    runner.current = new Batch(
      call,
      response.review,
      entries,
      delay,
      setProgress,
      true,
    );
    void runner.current.start();
  }
  const controls = (
    <div className="cmp-controls">
      {progress ? (
        <div aria-live="polite">
          <div className="cmp-line">
            <h2>{progress.status}</h2>
            <strong>
              {processed} of {ready} processed
            </strong>
          </div>
          <progress
            aria-label="Campaign progress"
            max={ready}
            value={processed}
          />
          <p>
            {accepted} {web ? 'sent in WhatsApp Web' : 'accepted by Meta'} ·{' '}
            {skippedDuringRun > 0 && (
              <>{skippedDuringRun} skipped during this run · </>
            )}
            {processed - accepted - skippedDuringRun} other outcomes ·{' '}
            {ready - processed} remaining
          </p>
          {web && progress.status === 'Completed' && (
            <p>
              All eligible rows have been processed. No recipients remain.
              {skippedDuringRun > 0 && (
                <> Open Needs review to check the skipped recipients.</>
              )}
            </p>
          )}
          <p>
            {web
              ? 'Sent means the message appeared in WhatsApp Web. Delivery is unconfirmed.'
              : 'Acceptance does not confirm delivery.'}{' '}
            Download the report before closing this page.
          </p>
          {web && !done && review && (
            <p>
              {progress.current !== null && (
                <>
                  Checking row {progress.current}. Keep WhatsApp active and
                  avoid clicking or typing there.{' '}
                </>
              )}
              This batch expires at{' '}
              {new Date(review.expires).toLocaleTimeString()}. Pause takes
              effect after the current row.
            </p>
          )}
          {progress.error && (
            <p role="alert" className="error-notice">
              {progress.error}
            </p>
          )}
          <div className="cmp-actions">
            {done ? (
              <button className="button secondary" onClick={edit}>
                Back to setup
              </button>
            ) : (
              <>
                {progress.status === 'Running' && (
                  <button
                    className="button secondary"
                    onClick={() => runner.current?.pause()}
                  >
                    Pause
                  </button>
                )}
                {progress.status === 'Paused' && (
                  <button
                    className="button primary"
                    onClick={() => runner.current?.resume()}
                  >
                    Resume
                  </button>
                )}
                <button
                  className="button secondary"
                  disabled={progress.status === 'Stopping'}
                  onClick={() => runner.current?.stop()}
                >
                  Stop
                </button>
              </>
            )}
          </div>
        </div>
      ) : review ? (
        <>
          {ready > 0 && !web ? (
            <>
              <p>
                Send from <strong>{catalog?.sender}</strong>. Keep this page
                open. Review expires at{' '}
                {new Date(review.expires).toLocaleTimeString()}. Meta charges
                may apply.
              </p>
              {(ready - 1) * delay * 1000 >= review.expires - Date.now() && (
                <p className="error-notice" role="alert">
                  This review will expire before the batch finishes. Refresh
                  templates or split the list into smaller batches.
                </p>
              )}
              <label className="cmp-check">
                <input
                  type="checkbox"
                  checked={consent}
                  onChange={(e) => setConsent(e.target.checked)}
                />
                I reviewed these messages and numbers. Every recipient opted in,
                and I excluded opt-outs and paused chats.
              </label>
              {recent && (
                <label className="cmp-check">
                  <input
                    type="checkbox"
                    checked={windowOpen}
                    onChange={(e) => setWindowOpen(e.target.checked)}
                  />
                  Each customer messaged this sender in the last 24 hours and
                  their reply window is still open.
                </label>
              )}
            </>
          ) : (
            <p>All rows were excluded. Check the individual reasons below.</p>
          )}
          <div className="cmp-actions">
            <button className="button secondary" onClick={edit}>
              Edit list
            </button>
            {ready > 0 && !web && (
              <button
                className="button primary"
                disabled={!enabled || !consent || (recent && !windowOpen)}
                onClick={(e) => {
                  if (e.nativeEvent.isTrusted) start();
                }}
              >
                Start campaign · {ready}
              </button>
            )}
          </div>
        </>
      ) : web ? (
        <>
          <label className="cmp-check">
            <input
              type="checkbox"
              checked={consent}
              disabled={!canStartWeb}
              onChange={(e) => setConsent(e.target.checked)}
            />
            I reviewed the numbers and messages, verified the signed-in WhatsApp
            account and confirmed every recipient opted in. I understand
            WhatsApp may restrict this account for automated sending.
          </label>
          {businessPreview && (
            <>
              <button
                type="button"
                className="button secondary wide"
                disabled={!canStartWeb || !consent}
                onClick={(e) => {
                  if (e.nativeEvent.isTrusted) void startWeb(true);
                }}
              >
                Test contact verification
              </button>
              <p role="status">
                {(consent && testResult) ||
                  'Opens the first eligible contact and checks the number without typing or sending.'}
              </p>
            </>
          )}
          <button
            type="button"
            className="button primary wide"
            disabled={!canStartWeb || !consent}
            onClick={(e) => {
              if (e.nativeEvent.isTrusted) void startWeb();
            }}
          >
            {checking ? 'Checking WhatsApp Web…' : 'Start campaign · ' + ready}
          </button>
          {checking && (
            <button
              type="button"
              className="button secondary wide"
              onClick={() => {
                if (businessPreview) {
                  cancelTest.current?.();
                  cancelTest.current = null;
                }
                pendingWeb.current = null;
                setChecking(false);
                setConsent(false);
              }}
            >
              Stop
            </button>
          )}
          <p role="status">{reviewHint()}</p>
        </>
      ) : (
        <>
          <button
            type="button"
            className="button primary wide"
            disabled={!enabled || !ready || !catalog || locked || !name.trim()}
            onClick={() => void check()}
          >
            {checking ? 'Checking opt-outs…' : 'Review campaign'}
          </button>
          <p role="status">{reviewHint()}</p>
        </>
      )}
    </div>
  );
  return (
    <div className="cmp-shell">
      <div className="cmp-title">
        <div>
          <span className="eyebrow">
            {web ? 'WHATSAPP WEB' : 'WHATSAPP BUSINESS API'}
          </span>
          <h1>Campaigns</h1>
          <p>
            Match a message to each customer, then review the list before
            sending.
          </p>
        </div>
        <button
          className="button secondary"
          onClick={() => downloadCsv('replio-sample.csv', sample)}
        >
          ↓ Sample CSV
        </button>
      </div>
      <div
        className="cmp-modes cmp-transport"
        role="group"
        aria-label="Send through"
      >
        <button
          type="button"
          aria-pressed={!web}
          disabled={locked}
          onClick={() => selectSender(false)}
        >
          WhatsApp Business API
        </button>
        <button
          type="button"
          aria-pressed={web}
          disabled={locked}
          onClick={() => selectSender(true)}
        >
          WhatsApp Web
        </button>
      </div>
      {web && (
        <div className="cmp-guidance">
          <strong>Sign in to exactly one WhatsApp Web tab.</strong>
          <p>
            Keep this page open in a separate window. Leave WhatsApp active and
            do not click or type there during the campaign.
          </p>
          <p>
            Replio opens a phone link for each reviewed number. WhatsApp reloads
            in the same tab, and the number may appear in browser history.
          </p>
        </div>
      )}
      {error && (
        <p className="error-notice" role="alert">
          {error}
        </p>
      )}
      <div className="cmp-grid">
        <div>
          <section className="cmp-card">
            <fieldset disabled={locked}>
              <div className="cmp-line">
                <h2>Import recipients</h2>
                {sheet && (
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => {
                      setFileName('');
                      setName('');
                      setBook([]);
                      choose([], 0);
                    }}
                  >
                    Clear file
                  </button>
                )}
              </div>
              <label className="cmp-upload">
                <input
                  type="file"
                  accept=".xlsx,.csv"
                  aria-label="Upload Excel or CSV"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) void load(file);
                  }}
                />
                <span className="cmp-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24">
                    <path d="M12 16V3m-5 5 5-5 5 5M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5" />
                  </svg>
                </span>
                <strong>
                  {reading
                    ? 'Reading…'
                    : fileName || 'Choose an Excel or CSV file'}
                </strong>
                <span>
                  {fileName
                    ? 'Choose a different file'
                    : '.xlsx or UTF-8 CSV · 5 MB · 2,000 rows'}
                </span>
              </label>
              {!sheet && (
                <p>
                  Use a header row with mobile numbers and messages. For Google
                  Sheets, download a CSV or Excel copy first.
                </p>
              )}
              {sheet && (
                <>
                  <label className="field">
                    Campaign name
                    <input
                      value={name}
                      maxLength={80}
                      onChange={(e) => {
                        setName(e.target.value);
                        setConsent(false);
                      }}
                    />
                  </label>
                  {book.length > 1 && (
                    <label className="field">
                      Worksheet
                      <select
                        value={tab}
                        onChange={(e) => choose(book, Number(e.target.value))}
                      >
                        {book.map((entry, i) => (
                          <option key={i} value={i}>
                            {entry.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <Compose
                    web={web}
                    sheet={sheet}
                    map={map}
                    localCount={localCount}
                    change={(patch) => {
                      setConsent(false);
                      setMap({ ...map, ...patch });
                      setError('');
                    }}
                    catalog={catalog}
                  />
                  <label className="field">
                    Time between requests
                    <select
                      value={delay}
                      onChange={(e) => {
                        setDelay(Number(e.target.value));
                        setConsent(false);
                      }}
                    >
                      {[1, 2, 5, 10, 30].map((time) => (
                        <option key={time} value={time}>
                          {time} second{time === 1 ? '' : 's'}
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              )}
            </fieldset>
          </section>
          <Connection
            key={web ? 'web' : 'api'}
            web={web}
            busy={connecting}
            setBusy={(busy) => {
              setConnecting(busy);
              if (busy) setConsent(false);
            }}
            catalog={catalog}
            connected={(next) => {
              setCatalog(next);
              setMap((current) => ({
                ...current,
                template: null,
                variables: [],
              }));
              setError('');
            }}
            call={call}
            profileId={profileId}
            locked={locked}
          />
        </div>
        <section className="cmp-card cmp-preview" aria-label="Campaign preview">
          <div className="cmp-line">
            <h2>{review ? name : 'Message preview'}</h2>
            <span className="cmp-tag">
              {progress?.status ?? (review ? 'Final review' : 'Draft')}
            </span>
          </div>
          <div className="cmp-stats">
            <div>
              <b>{rows.length}</b>Rows
            </div>
            <div>
              <b>{progress ? accepted : ready}</b>
              {progress ? (web ? 'Sent' : 'Accepted') : 'Eligible'}
            </div>
            <div>
              <b>{rows.length - ready + skippedDuringRun}</b>Skipped
            </div>
          </div>
          {sheet ? (
            <>
              {controls}
              <Preview
                key={fileName + '-' + tab}
                rows={rows}
                current={progress?.current ?? null}
                results={results}
                edit={!locked}
                filename={name}
                exclude={(row) => {
                  setConsent(false);
                  const next = new Set(excluded);
                  if (next.has(row)) next.delete(row);
                  else next.add(row);
                  setExcluded(next);
                }}
              />
            </>
          ) : (
            <div className="cmp-empty">
              <svg viewBox="0 0 180 110" aria-hidden="true">
                <rect
                  x="14"
                  y="6"
                  width="109"
                  height="90"
                  rx="12"
                  fill="#eef3e9"
                  stroke="#cbdbcb"
                />
                <path
                  d="M15 30h107M15 51h107M15 72h107M54 30v65M89 30v65"
                  stroke="#c3d7c3"
                />
                <path
                  d="M27 18h24"
                  stroke="#659375"
                  strokeWidth="4"
                  strokeLinecap="round"
                />
                <path
                  d="M83 40h71q11 0 11 11v31q0 11-11 11h-50l-17 11V93h-4q-11 0-11-11V51q0-11 11-11"
                  fill="#345b41"
                />
                <path
                  d="M89 58h57M89 72h39"
                  stroke="#eaffeb"
                  strokeWidth="4"
                  strokeLinecap="round"
                />
              </svg>
              <h3>See what each customer will receive</h3>
              <p>
                Upload a spreadsheet to check numbers, spot duplicates and
                preview personalized messages. You can try the sample before
                connecting a sender.
              </p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
