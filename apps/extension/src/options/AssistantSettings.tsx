import { useState } from 'react';
import type {
  AnswerCandidate,
  BusinessProfile,
  AssistantPreferences,
  MenuChoice,
  Usage,
} from '@assistant/contracts';
import {
  AssistantPreferencesSchema,
  MenuChoiceSchema,
} from '@assistant/contracts';
import { menuText } from '@assistant/core';
import { ApprovedAnswers } from './ApprovedAnswers.js';

interface Editor {
  prefs: AssistantPreferences;
  update: (change: Partial<AssistantPreferences>) => void;
}
interface SettingsProps extends Editor {
  profile: BusinessProfile;
  usage: Usage | undefined;
  candidate: AnswerCandidate | undefined;
  savedExpiryDays: number | undefined;
  factsChanged: boolean;
}

function Memory({ prefs, update }: Editor) {
  return (
    <section
      id="memory"
      className="card form-card"
      aria-labelledby="memory-title"
    >
      <h2 id="memory-title">Conversation memory</h2>
      <p className="muted">
        Help Replio understand follow-up questions in the same chat.
      </p>
      <label className="consent-option">
        <input
          type="checkbox"
          aria-label="Remember recent replies"
          checked={prefs.memoryEnabled}
          onChange={(e) => update({ memoryEnabled: e.target.checked })}
        />
        <span>
          <strong>Remember recent replies</strong>
          <span className="small muted">
            Replio keeps recent questions and confirmed automatic replies for
            this browser session. It shares that context with your AI provider
            when asking for a reply. Reset a chat from the side panel.
          </span>
        </span>
      </label>
      <div className="field-grid">
        <label className="field">
          Recent exchanges
          <select
            disabled={!prefs.memoryEnabled}
            value={prefs.memoryTurns}
            onChange={(e) => update({ memoryTurns: Number(e.target.value) })}
          >
            {[1, 2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>
                {n} {n === 1 ? 'exchange' : 'exchanges'}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Session length (minutes)
          <input
            type="number"
            required
            min={1}
            max={1440}
            value={
              Number.isFinite(prefs.memoryMinutes) ? prefs.memoryMinutes : ''
            }
            onChange={(e) => update({ memoryMinutes: e.target.valueAsNumber })}
          />
          <span className="field-hint">
            Applies to memory and menu choices. Enter 1–1,440 minutes.
          </span>
        </label>
      </div>
    </section>
  );
}

function Menu({ prefs, update }: Editor) {
  const [editing, setEditing] = useState(false);
  const { choices } = prefs;
  function editChoice(index: number, edit: Partial<MenuChoice>) {
    setEditing(true);
    update({
      choices: choices.map((choice, i) =>
        i === index ? { ...choice, ...edit } : choice,
      ),
    });
  }
  return (
    <section className="card form-card" id="menu" aria-labelledby="menu-title">
      <h2 id="menu-title">Intelligent menu</h2>
      <p className="muted">
        Give customers up to eight numbered choices. The menu works with memory
        turned off.
      </p>
      <label className="consent-option">
        <input
          type="checkbox"
          aria-label="Show a menu after greetings"
          checked={prefs.menuEnabled}
          onChange={(e) => update({ menuEnabled: e.target.checked })}
        />
        <span>
          <strong>Show a menu after greetings</strong>
          <span className="small muted">
            Customers can also type “menu” or use a matching phrase. After
            Replio sends a menu automatically, it accepts a number during the
            session.
          </span>
        </span>
      </label>
      <div className="menu-preview">
        <span className="eyebrow">CUSTOMER PREVIEW</span>
        <p dir="auto">{menuText(prefs)}</p>
      </div>
      {prefs.menuEnabled || editing ? (
        <>
          <label className="field">
            Welcome message
            <textarea
              rows={2}
              maxLength={500}
              required
              value={prefs.welcome}
              onChange={(e) => {
                setEditing(true);
                update({ welcome: e.target.value });
              }}
            />
          </label>
          <p className="muted">
            Separate matching phrases with commas. Use confirmed public
            information in replies. Menu choices cannot look up a live
            application status.
          </p>
          {choices.map((choice, i) => (
            <fieldset key={i} className="choice-editor">
              <legend>Choice {i + 1}</legend>
              <div className="field-grid">
                <label className="field">
                  Label
                  <input
                    value={choice.label}
                    maxLength={60}
                    required
                    onChange={(e) => editChoice(i, { label: e.target.value })}
                  />
                </label>
                <label className="field">
                  Action
                  <select
                    value={choice.action}
                    onChange={(e) => {
                      const action = MenuChoiceSchema.shape.action.parse(
                        e.target.value,
                      );
                      editChoice(i, { action, reply: '' });
                    }}
                  >
                    <option value="ANSWER">Give an answer</option>
                    <option value="CALLBACK">Save a callback request</option>
                    <option value="OTHER">Ask for more details</option>
                  </select>
                </label>
              </div>
              <label className="field">
                Matching phrases
                <input
                  value={choice.keywords}
                  maxLength={200}
                  onChange={(e) => editChoice(i, { keywords: e.target.value })}
                />
              </label>
              {choice.action === 'CALLBACK' ? (
                <p className="small muted">
                  Replio adds this request to Admin follow-ups and uses your
                  saved follow-up reply. Your team makes the call.
                </p>
              ) : (
                <label className="field">
                  {choice.action === 'ANSWER'
                    ? 'Reply'
                    : 'Follow-up question (optional)'}
                  <textarea
                    rows={2}
                    maxLength={1000}
                    required={choice.action === 'ANSWER'}
                    value={choice.reply}
                    placeholder={
                      choice.action === 'OTHER'
                        ? 'Please type your question so we can help.'
                        : ''
                    }
                    onChange={(e) => editChoice(i, { reply: e.target.value })}
                  />
                </label>
              )}
              {choices.length > 1 && (
                <button
                  type="button"
                  className="text-button"
                  aria-label={`Remove choice ${i + 1}`}
                  onClick={() =>
                    update({ choices: choices.filter((_, j) => i !== j) })
                  }
                >
                  Remove choice
                </button>
              )}
            </fieldset>
          ))}
          <button
            type="button"
            className="button secondary"
            disabled={choices.length >= 8}
            onClick={() => {
              setEditing(true);
              update({
                choices: [
                  ...choices,
                  { label: '', keywords: '', action: 'ANSWER', reply: '' },
                ],
              });
            }}
          >
            Add choice
          </button>
        </>
      ) : (
        <button
          type="button"
          className="text-button"
          onClick={() => setEditing(true)}
        >
          Customize menu
        </button>
      )}
    </section>
  );
}

function UsageSummary({
  prefs,
  update,
  usage,
}: Editor & { usage: Usage | undefined }) {
  const local = usage ? usage.menu + usage.cache + usage.rule : 0;
  const total = local + (usage?.ai ?? 0);
  const savings = new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency: prefs.currency,
    maximumFractionDigits: 6,
  });
  return (
    <section
      id="usage"
      className="card form-card"
      aria-labelledby="usage-title"
    >
      <div className="card-heading">
        <h2 id="usage-title">AI usage &amp; savings</h2>
        {usage && usage.since > 0 && (
          <span className="small muted">
            Since {new Date(usage.since).toLocaleDateString()}
          </span>
        )}
      </div>
      {usage ? (
        <>
          <div className="usage-summary">
            <div>
              <span>Local replies</span>
              <strong>{local.toLocaleString()}</strong>
            </div>
            <div>
              <span>AI requests</span>
              <strong>{usage.ai.toLocaleString()}</strong>
            </div>
            <div>
              <span>Estimated savings</span>
              <strong>
                {prefs.costPerCall > 0
                  ? savings.format(local * prefs.costPerCall)
                  : '—'}
              </strong>
            </div>
          </div>
          {total > 0 && (
            <div className="usage-share">
              <progress
                aria-label="Share handled locally"
                max={total}
                value={local}
              />
              <strong>{Math.round((local / total) * 100)}% local</strong>
            </div>
          )}
          <p>
            Menus {usage.menu.toLocaleString()} · Cache hits{' '}
            {usage.cache.toLocaleString()} · Rules {usage.rule.toLocaleString()}
          </p>
          <p className="muted">
            Counts local replies generated and AI requests, including retries.
            These totals do not confirm delivery or provider charges.
          </p>
        </>
      ) : (
        <p className="muted">Usage counts are unavailable for this business.</p>
      )}
      <div className="field-grid">
        <label className="field">
          Estimated cost per AI request
          <input
            type="number"
            required
            min={0}
            max={100}
            step="any"
            value={Number.isFinite(prefs.costPerCall) ? prefs.costPerCall : ''}
            onChange={(e) => update({ costPerCall: e.target.valueAsNumber })}
          />
        </label>
        <label className="field">
          Currency
          <select
            value={prefs.currency}
            onChange={(e) =>
              update({
                currency: AssistantPreferencesSchema.shape.currency.parse(
                  e.target.value,
                ),
              })
            }
          >
            <option value="INR">INR · Indian rupee</option>
            <option value="USD">USD · US dollar</option>
            <option value="EUR">EUR · Euro</option>
            <option value="GBP">GBP · British pound</option>
          </select>
        </label>
      </div>
      <p className="muted">
        For an estimate, enter your average cost. Replio assumes each local
        reply replaces one AI request and applies this rate to the full period.
      </p>
    </section>
  );
}

export function AssistantSettings(props: SettingsProps) {
  return (
    <>
      <Memory {...props} />
      <Menu {...props} />
      <ApprovedAnswers {...props} />
      <UsageSummary {...props} />
    </>
  );
}
