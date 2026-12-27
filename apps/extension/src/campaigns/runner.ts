import { WebCampaignFailureSchema } from '@assistant/contracts';
import type {
  CampaignEntry,
  CampaignResult,
  CampaignResponse,
  CampaignReview,
} from '@assistant/contracts';
import type { CampaignCall } from '../messaging/campaign.js';

export const errors: Record<
  Extract<CampaignResponse, { kind: 'ERROR' }>['code'],
  string
> = {
  WEB_TAB:
    'Open exactly one WhatsApp Web tab, sign in and wait for chats to load. Keep that tab active while sending.',
  WEB_DRAFT:
    'WhatsApp has a draft. Review it and leave the message box empty before starting.',
  WEB_LOADING:
    'The WhatsApp conversation did not finish loading. Wait for the chat and message box to appear before reviewing the remaining rows.',
  WEB_CHANGED:
    'The chat or message box changed before sending. Check the selected recipient and any draft.',
  WEB_INSERT:
    'Replio could not confirm the exact message in the box. Check the draft and its line breaks before continuing.',
  WEB_CONTROL:
    'Replio could not find a single enabled Send button. Check the draft and the WhatsApp Send control in Business settings.',
  WEB_STOPPED:
    'WhatsApp Web changed or stopped responding. Check the last chat before starting again.',
  WEB_INTERACTION:
    'Replio stopped because someone used the WhatsApp tab. Check the last chat. Leave WhatsApp active and avoid clicking or typing during a campaign.',
  OFFLINE: 'Start the Replio backend and reconnect the sender.',
  PAIRING:
    'Open sender setup and paste the campaign pairing code for this business.',
  CATALOG_FAILED:
    'Check the Meta token, phone number ID, business account ID and management permission, then reconnect.',
  STALE:
    'The review expired or changed. Refresh the sender and review this file again.',
  DISABLED:
    'Enable Replio and check that the business is active before reviewing.',
  INVALID: 'Check the selected message, columns and approved template.',
  BUSY: 'Another operation is in progress or the backend is busy. Wait and review again.',
  STORAGE: 'Local storage is unavailable. Check the backend before continuing.',
  PROFILE: 'Business settings changed. Review the campaign again.',
  UNAVAILABLE:
    'The campaign service is unavailable. Restart the updated backend and reload Replio.',
  LIMIT: 'The reviewed data exceeds 8 MB. Split the file into smaller batches.',
  HOURS: 'Sending is outside the configured business hours.',
  TAKEOVER:
    'This chat is paused. Review the contact before starting another batch.',
};
const webErrors: Partial<typeof errors> = {
  STALE: 'The review expired. Check the remaining rows before starting again.',
  INVALID: 'Check the phone and message columns in your spreadsheet.',
  BUSY: 'Another campaign or reply is in progress. Wait for it to finish.',
  STORAGE:
    'Replio could not check local records. Check Chrome storage before continuing.',
  UNAVAILABLE:
    'Replio lost contact with the extension. Check the last chat and reload Replio before continuing.',
};
export function describeFailure(response: CampaignResponse, web = false) {
  const code = response.kind === 'ERROR' ? response.code : 'UNAVAILABLE';
  return (web && webErrors[code]) || errors[code];
}

export type Progress = {
  status:
    'Starting' | 'Running' | 'Paused' | 'Stopping' | 'Stopped' | 'Completed';
  current: number | null;
  results: Map<number, CampaignResult>;
  error: string;
};
const fatal: Partial<Record<CampaignResult, string>> = {
  WEB_BLOCKED:
    'WhatsApp Web could not safely send this row. Check the selected chat and any unsent draft.',
  UNKNOWN:
    'Meta acceptance is unconfirmed. Check WhatsApp Manager before sending again.',
  AUTH_ERROR: 'Meta rejected the credentials. Update your sender setup.',
  RATE_LIMITED: 'Meta applied a rate limit. Review the remaining rows later.',
  TEMPLATE_ERROR:
    'Meta rejected the template. Check its approval and language.',
};
export class Batch {
  private state: Progress;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;
  private ended = false;
  private index = 0;
  private entries: CampaignEntry[];
  constructor(
    private readonly call: CampaignCall,
    private readonly review: CampaignReview,
    entries: CampaignEntry[],
    private readonly delay: number,
    private readonly publish: (progress: Progress) => void,
    private readonly web = false,
  ) {
    const results = new Map<number, CampaignResult>(
      review.skipped.map((item) => [item.row, item.reason]),
    );
    this.state = { status: 'Starting', current: null, results, error: '' };
    this.entries = entries.filter((entry) => !results.has(entry.row));
  }
  private update(patch: Partial<Progress>) {
    this.state = { ...this.state, ...patch };
    if (this.state.status === 'Stopped' || this.state.status === 'Completed')
      this.endWeb();
    if (!this.closed) this.publish(this.state);
  }
  private endWeb() {
    if (!this.web || this.ended) return;
    this.ended = true;
    void this.call({ action: 'WEB_END', id: this.review.id });
  }
  private get windowConfirmed() {
    return !this.web && this.entries[0]?.content.type === 'text';
  }
  private started = false;
  async start() {
    if (this.started || this.closed || this.ended || !this.entries.length)
      return;
    this.started = true;
    this.update({});
    const response = await this.call({
      action: 'START',
      id: this.review.id,
      consentConfirmed: true,
      windowConfirmed: this.windowConfirmed,
    });
    if (this.closed || this.state.status !== 'Starting') return;
    if (response.kind !== 'OK') {
      this.update({
        status: 'Stopped',
        error: describeFailure(response, this.web),
      });
      return;
    }
    this.update({ status: 'Running' });
    await this.next();
  }
  private async next() {
    if (
      this.closed ||
      this.state.status !== 'Running' ||
      this.state.current !== null
    )
      return;
    const entry = this.entries[this.index];
    if (!entry) return;
    this.update({ current: entry.row });
    const response = await this.call({
      action: 'SEND',
      id: this.review.id,
      entry,
      consentConfirmed: true,
      windowConfirmed: this.windowConfirmed,
    });
    if (this.closed) return;
    const results = new Map(this.state.results);
    if (response.kind !== 'RESULT') {
      const failure = WebCampaignFailureSchema.safeParse(
        response.kind === 'ERROR' ? response.code : null,
      );
      if (this.web && failure.success) results.set(entry.row, failure.data);
      else if (
        response.kind !== 'ERROR' ||
        ['OFFLINE', 'STORAGE', 'UNAVAILABLE'].includes(response.code)
      )
        results.set(entry.row, 'UNKNOWN');
      this.update({
        current: null,
        results,
        status: 'Stopped',
        error: describeFailure(response, this.web),
      });
      return;
    }
    const unexpected = this.web
      ? ![
          'WEB_SENT',
          'WEB_PAUSED',
          'WEB_BLOCKED',
          'WEB_UNVERIFIED',
          'WEB_NO_NUMBER',
          'OPTED_OUT',
          'PREVIOUS_ATTEMPT',
        ].includes(response.result)
      : response.result.startsWith('WEB_');
    const result = unexpected ? 'UNKNOWN' : response.result;
    results.set(entry.row, result);
    this.index++;
    const error =
      this.web && result === 'UNKNOWN'
        ? 'Replio could not confirm an outgoing message. Check the chat before sending again.'
        : (fatal[result] ?? '');
    const status =
      error || this.stopping
        ? 'Stopped'
        : this.index === this.entries.length
          ? 'Completed'
          : this.state.status;
    this.update({ current: null, results, status, error });
    if (status === 'Running') this.schedule();
  }
  private schedule() {
    this.timer = setTimeout(() => void this.next(), this.delay * 1000);
  }
  pause() {
    if (this.state.status !== 'Running') return;
    clearTimeout(this.timer);
    this.update({ status: 'Paused' });
  }
  resume() {
    if (this.state.status !== 'Paused' || this.closed) return;
    this.update({ status: 'Running' });
    if (this.state.current === null) this.schedule();
  }
  private stopping = false;
  stop() {
    this.stopping = true;
    this.endWeb();
    clearTimeout(this.timer);
    this.update({
      status: this.state.current === null ? 'Stopped' : 'Stopping',
    });
  }
  close() {
    this.closed = true;
    this.endWeb();
    clearTimeout(this.timer);
  }
}
