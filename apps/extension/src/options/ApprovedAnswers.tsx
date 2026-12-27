import { useState } from 'react';
import { localDecision } from '@assistant/core';
import type {
  AnswerCandidate,
  BusinessProfile,
  AssistantPreferences,
} from '@assistant/contracts';

interface AnswerSettings {
  profile: BusinessProfile;
  prefs: AssistantPreferences;
  update: (change: Partial<AssistantPreferences>) => void;
  factsChanged: boolean;
  candidate: AnswerCandidate | undefined;
  savedExpiryDays: number | undefined;
}

export function ApprovedAnswers({
  profile,
  prefs,
  update,
  factsChanged,
  candidate,
  savedExpiryDays,
}: AnswerSettings) {
  const { answers, cacheEnabled, threshold, expiryDays } = prefs;
  const [sample, setSample] = useState('');
  // Simulate the current form locally. This never approves a new answer,
  // stores the example, opens a callback or calls the provider.
  const now = Date.now();
  const preview =
    sample.trim() && cacheEnabled
      ? localDecision(
          {
            ...profile,
            assistant: {
              ...prefs,
              answers: answers.map((entry) =>
                entry.approvedAt === 0
                  ? { ...entry, approvedAt: now }
                  : {
                      ...entry,
                      stale:
                        entry.stale ||
                        factsChanged ||
                        now - entry.approvedAt >=
                          Math.min(savedExpiryDays ?? expiryDays, expiryDays) *
                            86_400_000,
                    },
              ),
            },
          },
          sample,
          false,
          now,
        )
      : undefined;
  const canAdd = answers.length < 50;
  const showCandidate =
    cacheEnabled &&
    candidate &&
    canAdd &&
    !factsChanged &&
    !answers.some(
      (entry) =>
        entry.question.toLowerCase() === candidate.question.toLowerCase(),
    );
  function add({ question, answer }: AnswerCandidate) {
    update({
      answers: [...answers, { question, answer, approvedAt: 0, stale: false }],
    });
  }
  function edit(index: number, change: Partial<AnswerCandidate>) {
    update({
      answers: answers.map((entry, i) =>
        i === index
          ? { ...entry, ...change, approvedAt: 0, stale: false }
          : entry,
      ),
    });
  }
  return (
    <section
      className="card form-card"
      id="cache"
      aria-labelledby="cache-title"
    >
      <h2 id="cache-title">Semantic cache</h2>
      <p className="muted">
        Replio compares questions locally and reuses your approved answer when
        the meaning is close. If no answer matches, it follows your normal reply
        settings.
      </p>
      <label className="consent-option">
        <input
          type="checkbox"
          aria-label="Reuse approved answers"
          checked={cacheEnabled}
          onChange={(e) => update({ cacheEnabled: e.target.checked })}
        />
        <span>
          <strong>Reuse approved answers</strong>
          <span className="small muted">
            A match uses the exact reply below without an AI request. A higher
            threshold makes matching stricter.
          </span>
        </span>
      </label>
      <div className="field-grid">
        <label className="field">
          Match threshold · {Math.round(threshold * 100)}%
          <input
            aria-label="Match threshold"
            type="range"
            min={65}
            max={100}
            value={Math.round(threshold * 100)}
            onChange={(e) =>
              update({ threshold: e.target.valueAsNumber / 100 })
            }
          />
        </label>
        <label className="field">
          Answer expiry (days)
          <input
            type="number"
            min={1}
            max={365}
            required
            value={Number.isFinite(expiryDays) ? expiryDays : ''}
            onChange={(e) => update({ expiryDays: e.target.valueAsNumber })}
          />
        </label>
      </div>
      <h3>Approved answers · {answers.length}/50</h3>
      <p>
        Only add public FAQs. Remove names, contact details, IDs, links and
        individual order updates. Saving changes approves new and edited answers
        for anyone who asks.
      </p>
      <p className="muted">
        Changes to your business name, hours, default language, business
        information or reply instructions mark existing answers stale. Review
        stale or expired answers before using them again.
      </p>
      {cacheEnabled && !showCandidate && !answers.length && (
        <p className="muted">
          Use Add answer to write your own FAQ. If you already save customer
          questions for follow-ups, you can also review eligible AI replies
          here.
        </p>
      )}
      {cacheEnabled && answers.length > 0 && (
        <div className="candidate-review">
          <label className="field">
            Test a question locally
            <input
              type="text"
              autoComplete="off"
              maxLength={300}
              value={sample}
              placeholder="Try asking the same question another way"
              onChange={(e) => setSample(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.preventDefault();
              }}
            />
          </label>
          <p className="small muted">
            Preview the current settings before saving. This test never sends
            messages or uses AI.
          </p>
          {sample.trim() && (
            <div aria-live="polite">
              {!preview ? (
                <strong>No local match</strong>
              ) : preview.action === 'CALLBACK' ? (
                <strong>Routes to Admin follow-ups</strong>
              ) : (
                <>
                  <strong>
                    {preview.source === 'cache' ? 'FAQ match' : 'Menu reply'}
                  </strong>
                  <p dir="auto">{preview.reply}</p>
                </>
              )}
            </div>
          )}
        </div>
      )}
      {showCandidate && (
        <div className="candidate-review">
          <strong>Suggested for review</strong>
          <p dir="auto">{candidate.question}</p>
          <p dir="auto">{candidate.answer}</p>
          <button
            type="button"
            className="button secondary"
            onClick={() => add(candidate)}
          >
            Approve for reuse
          </button>
        </div>
      )}
      {answers.map((entry, i) => {
        const pending = entry.approvedAt === 0;
        const stale = entry.stale || factsChanged;
        const expired =
          entry.approvedAt +
            Math.min(savedExpiryDays ?? expiryDays, expiryDays) * 86_400_000 <=
          Date.now();
        const status = pending
          ? 'Pending save'
          : expired
            ? 'Expired'
            : stale
              ? 'Stale'
              : 'Approved';
        return (
          <details className="approved-answer" key={i} open={pending}>
            <summary>
              <span
                className={`pill ${status === 'Approved' ? 'pill-green' : 'pill-muted'}`}
              >
                {status}
              </span>
              {entry.question || `Question ${i + 1}`}
            </summary>
            <label className="field">
              Question {i + 1}
              <input
                value={entry.question}
                minLength={3}
                maxLength={300}
                required
                onChange={(e) => edit(i, { question: e.target.value })}
              />
            </label>
            <label className="field">
              Answer {i + 1}
              <textarea
                rows={3}
                maxLength={1000}
                required
                value={entry.answer}
                onChange={(e) => edit(i, { answer: e.target.value })}
              />
            </label>
            <div className="handoff-actions">
              {!pending && (stale || expired) && (
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => edit(i, {})}
                >
                  Reapprove answer
                </button>
              )}
              <button
                type="button"
                className="text-button"
                onClick={() =>
                  update({ answers: answers.filter((_, j) => j !== i) })
                }
              >
                Delete answer
              </button>
            </div>
          </details>
        );
      })}
      <button
        type="button"
        className="button secondary"
        disabled={!canAdd}
        onClick={() => add({ question: '', answer: '' })}
      >
        Add answer
      </button>
    </section>
  );
}
