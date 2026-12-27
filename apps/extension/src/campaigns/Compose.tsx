import { templateSlots, type CampaignCatalog } from '@assistant/contracts';
import type { Sheet } from './spreadsheet.js';
import { templatePreview, type Mapping } from './mapping.js';

export function Compose({
  sheet,
  map,
  localCount,
  change,
  catalog,
  web,
}: {
  sheet: Sheet;
  map: Mapping;
  localCount: number;
  change: (patch: Partial<Mapping>) => void;
  catalog: CampaignCatalog | null;
  web: boolean;
}) {
  const columns = (
    label: string,
    value: number,
    update: (index: number) => void,
    empty = 'Select column',
  ) => (
    <label className="field">
      {label}
      <select value={value} onChange={(e) => update(Number(e.target.value))}>
        <option value={-1}>{empty}</option>
        {sheet.headers.map((name, i) => (
          <option key={name} value={i}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
  const modes = [
    ['template', 'First message'],
    ['column', 'Message column'],
    ['compose', 'Write a message'],
  ] as const;
  const templates = catalog?.templates ?? [];
  return (
    <>
      <div className="cmp-fields">
        {columns('Mobile number', map.phone, (phone) =>
          change({ phone, india: false }),
        )}
        <label className="field">
          Number format
          <select
            value={map.india ? 'IN' : 'INT'}
            onChange={(e) => change({ india: e.target.value === 'IN' })}
          >
            <option value="INT">With country code</option>
            <option value="IN">India (+91) · 10 digits</option>
          </select>
        </label>
      </div>
      {localCount > 0 && (
        <div className="cmp-local">
          <div>
            <strong>
              {localCount} {localCount === 1 ? 'row needs' : 'rows need'} a
              country code
            </strong>
            <p>
              Are these Indian mobiles? Add +91 to the local numbers in this
              column. International numbers stay unchanged.
            </p>
          </div>
          <button
            type="button"
            className="button secondary"
            onClick={() => change({ india: true })}
          >
            Use India (+91)
          </button>
        </div>
      )}
      {map.india && (
        <p className="field-hint" role="status">
          Check the +91 numbers in the preview. For other countries, include the
          full international number in the file.
        </p>
      )}
      {columns(
        'Consent column',
        map.consent,
        (consent) => change({ consent }),
        'Confirm consent at review',
      )}
      <p className="field-hint">
        {map.consent < 0
          ? 'Only include customers who agreed to these WhatsApp updates.'
          : 'Only affirmative values such as Yes, True or 1 qualify. Other rows are excluded.'}
      </p>
      <div className="cmp-divider" />
      <h2>Message</h2>
      {web ? (
        <p>
          Replio verifies each full international number, saved or unsaved,
          before typing the exact row text with line breaks. It may open Contact
          info. It skips ambiguous matches and leaves existing drafts untouched.
        </p>
      ) : (
        <>
          <p>
            Unsaved numbers work here. Choose <strong>First message</strong> if
            you’ve never chatted or the last customer message was over 24 hours
            ago.
          </p>
          <div className="cmp-modes" role="group" aria-label="Message type">
            {modes.map(([mode, label]) => (
              <button
                type="button"
                key={mode}
                aria-pressed={map.mode === mode}
                onClick={() => change({ mode })}
              >
                {label}
              </button>
            ))}
          </div>
        </>
      )}
      {map.mode === 'column' &&
        columns('Message column', map.message, (message) =>
          change({ message }),
        )}
      {map.mode === 'compose' && (
        <>
          <label className="field">
            Message for all selected rows
            <textarea
              rows={4}
              placeholder="Hello {{Name}}, your order is ready."
              maxLength={4096}
              value={map.pattern}
              onChange={(e) => change({ pattern: e.target.value })}
            />
          </label>
          <div className="cmp-vars">
            {sheet.headers.map((name) => (
              <button
                type="button"
                key={name}
                onClick={() =>
                  change({
                    pattern: (map.pattern + '{{' + name + '}}').slice(0, 4096),
                  })
                }
              >
                + {name}
              </button>
            ))}
          </div>
          <p className="field-hint">
            Choose a column above to insert a personal detail. Blank values skip
            the row.
          </p>
        </>
      )}
      {map.mode === 'template' ? (
        <>
          <p className="field-hint">
            Meta requires an approved template for a new conversation. The
            preview uses that template and the fields you select.
          </p>
          <label className="field">
            Approved template
            <select
              disabled={!templates.length}
              value={map.template ? templates.indexOf(map.template) : -1}
              onChange={(e) => {
                const template = templates[Number(e.target.value)] ?? null;
                change({
                  template,
                  variables: template
                    ? Array<number>(templateSlots(template.body)).fill(-1)
                    : [],
                });
              }}
            >
              <option value={-1}>Choose a template</option>
              {templates.map((t, index) => (
                <option value={index} key={index}>
                  {t.name} · {t.language}
                </option>
              ))}
            </select>
          </label>
          {!templates.length && (
            <p className="cmp-hint">
              {catalog
                ? 'No compatible templates found. Create a text template in WhatsApp Manager. Once approved, select Refresh templates below.'
                : 'Connect a WhatsApp Business sender below to load approved templates.'}
            </p>
          )}
          {map.template && (
            <p className="cmp-bubble">{templatePreview(map.template)}</p>
          )}
          {map.variables.map((column, i) => (
            <div key={i}>
              {columns('Column for {{' + (i + 1) + '}}', column, (index) =>
                change({
                  variables: map.variables.map((v, n) => (i === n ? index : v)),
                }),
              )}
            </div>
          ))}
        </>
      ) : (
        !web && (
          <p className="cmp-hint">
            Use this option only if every customer messaged this sender within
            the last 24 hours.
          </p>
        )
      )}
    </>
  );
}
