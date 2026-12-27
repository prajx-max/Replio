import { useState } from 'react';
import type { CampaignCatalog } from '@assistant/contracts';
import type { CampaignCall } from '../messaging/campaign.js';
import { BACKEND_ORIGIN } from '../background/backend-client.js';
import { describeFailure } from './runner.js';
import { normalizePhone } from './mapping.js';

export function Connection({
  catalog,
  profileId,
  call,
  connected,
  locked,
  web,
  busy,
  setBusy,
}: {
  catalog: CampaignCatalog | null;
  profileId: string;
  call: CampaignCall;
  connected: (catalog: CampaignCatalog | null) => void;
  locked: boolean;
  web: boolean;
  busy: boolean;
  setBusy: (value: boolean) => void;
}) {
  const [code, setCode] = useState('');
  const [phone, setPhone] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [restore, setRestore] = useState(false);
  const target = normalizePhone(phone, false);
  async function connect(forget = false) {
    if (locked || web) return;
    setError('');
    setNotice('');
    setBusy(true);
    if (catalog) connected(null);
    const token = code.trim();
    setCode('');
    const response = await call(
      forget
        ? { action: 'FORGET' }
        : token
          ? { action: 'PAIR', token }
          : { action: 'CATALOG' },
    );
    if (response.kind === 'CATALOG') connected(response.catalog);
    else if (forget && response.kind === 'OK') connected(null);
    else {
      connected(null);
      setError(describeFailure(response));
    }
    setBusy(false);
  }
  async function suppress() {
    if (!target || locked) return;
    setError('');
    setBusy(true);
    const response = await call({
      action: 'SUPPRESS',
      phone: target,
      blocked: !restore,
    });
    if (response.kind === 'OK') {
      setPhone('');
      setNotice(
        'Number ending in ' +
          target.slice(-4) +
          (restore ? ' removed from opt-outs.' : ' added to opt-outs.'),
      );
      setRestore(false);
    } else setError(describeFailure(response, web));
    setBusy(false);
  }
  return (
    <section className="cmp-card cmp-connect">
      <div className="cmp-line">
        <h2>{web ? 'WhatsApp Web' : 'WhatsApp Business'}</h2>
        {!web && (
          <span className={'cmp-tag ' + (catalog ? 'good' : '')}>
            {catalog ? 'Connected' : 'Setup needed'}
          </span>
        )}
      </div>
      <fieldset disabled={locked}>
        {web ? (
          <p>
            Replio saves Web opt-outs for this business in this Chrome profile
            on this PC. If you paired an API sender, keep its backend running so
            Replio can check and update those opt-outs too.
          </p>
        ) : catalog ? (
          <div>
            <strong className="cmp-sender">{catalog.sender}</strong>
            <p>
              {catalog.templates.length} approved text{' '}
              {catalog.templates.length === 1 ? 'template' : 'templates'}{' '}
              available
            </p>
            <div className="cmp-actions">
              <button
                type="button"
                className="text-button"
                onClick={() => void connect()}
              >
                Refresh templates
              </button>
              <button
                type="button"
                className="text-button"
                onClick={() => void connect(true)}
              >
                Disconnect
              </button>
            </div>
          </div>
        ) : (
          <>
            <p>
              Start your local backend.{' '}
              <a
                href={
                  BACKEND_ORIGIN +
                  '/setup/campaigns?profileId=' +
                  encodeURIComponent(profileId)
                }
                target="_blank"
                rel="noreferrer"
              >
                Set up a sender ↗
              </a>{' '}
              to get a pairing code. Keep your Meta token on the setup page.
            </p>
            <label className="field">
              Campaign pairing code
              <input
                type="password"
                autoComplete="off"
                maxLength={43}
                placeholder="Paste your pairing code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </label>
            <div className="cmp-actions">
              <button
                type="button"
                className="button secondary"
                disabled={
                  Boolean(code) && !/^[a-zA-Z0-9_-]{43}$/.test(code.trim())
                }
                onClick={() => void connect()}
              >
                {busy
                  ? 'Connecting…'
                  : code
                    ? 'Connect sender'
                    : 'Use saved connection'}
              </button>
            </div>
          </>
        )}
        {(web || catalog) && (
          <details>
            <summary>Manage opt-outs</summary>
            <p>
              Exclude a number from future campaigns for this business. Update
              this list when customers ask to stop.
            </p>
            <label className="field">
              Phone with country code
              <input
                type="tel"
                placeholder="+91 …"
                maxLength={40}
                value={phone}
                onChange={(e) => {
                  setPhone(e.target.value);
                  setRestore(false);
                  setNotice('');
                }}
              />
            </label>
            <label className="cmp-check">
              <input
                type="checkbox"
                checked={restore}
                onChange={(e) => setRestore(e.target.checked)}
              />
              Remove this opt-out. I received new consent.
            </label>
            <button
              className="button secondary"
              type="button"
              disabled={!target}
              onClick={(e) => {
                if (e.nativeEvent.isTrusted) void suppress();
              }}
            >
              {restore ? 'Remove opt-out' : 'Add opt-out'}
            </button>
          </details>
        )}
      </fieldset>
      {notice && <p role="status">{notice}</p>}
      {error && (
        <p className="error-notice" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
