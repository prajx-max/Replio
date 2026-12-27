import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CampaignEntry,
  CampaignResponse,
  CampaignReview,
} from '@assistant/contracts';
import { Batch, errors, type Progress } from '../src/campaigns/runner.js';
import { campaignCall, type CampaignCall } from '../src/messaging/campaign.js';

const entries: CampaignEntry[] = [
  {
    row: 2,
    phone: '14155550101',
    content: { type: 'text', text: 'Your order is ready.' },
  },
  {
    row: 4,
    phone: '14155550102',
    content: { type: 'text', text: 'Your order has shipped.' },
  },
  {
    row: 7,
    phone: '14155550103',
    content: { type: 'text', text: 'Your order is on the way.' },
  },
];
const id = '2f0a6217-09e0-48f6-a78f-2752a4c649b3';
const ok: CampaignResponse = { kind: 'OK' };
const accepted: CampaignResponse = { kind: 'RESULT', result: 'ACCEPTED' };
const delayMs = 2000;

function delayed() {
  let finish!: (result: CampaignResponse) => void;
  const response = new Promise<CampaignResponse>((resolve) => {
    finish = resolve;
  });
  return { response, finish };
}

function fixture(
  skipped: CampaignReview['skipped'] = [],
  data = entries,
  web = false,
) {
  const call = vi.fn<CampaignCall>(async (command) =>
    command.action === 'SEND'
      ? web
        ? { kind: 'RESULT', result: 'WEB_SENT' }
        : accepted
      : ok,
  );
  const publish = vi.fn<(state: Progress) => void>();
  const review = { id, expires: Date.now() + 60000, skipped };
  const batch = new Batch(call, review, data, delayMs / 1000, publish, web);
  const current = () => publish.mock.calls.at(-1)?.[0];
  const sent = () =>
    call.mock.calls.flatMap(([command]) =>
      command.action === 'SEND' ? [command.entry.row] : [],
    );
  return { call, batch, current, sent, publish };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('reviewed WhatsApp campaign execution', () => {
  it('completes with no pending rows when the final Web recipient has no verifiable number', async () => {
    const h = fixture([], entries, true);
    h.call.mockImplementation(async (command) => {
      if (command.action !== 'SEND') return ok;
      return {
        kind: 'RESULT',
        result: command.entry.row === 7 ? 'WEB_NO_NUMBER' : 'WEB_SENT',
      };
    });
    await h.batch.start();
    await vi.runAllTimersAsync();
    expect(h.sent()).toEqual([2, 4, 7]);
    expect(h.current()).toMatchObject({
      status: 'Completed',
      current: null,
      error: '',
    });
    expect([...h.current()!.results]).toEqual([
      [2, 'WEB_SENT'],
      [4, 'WEB_SENT'],
      [7, 'WEB_NO_NUMBER'],
    ]);
    expect(h.call.mock.calls.at(-1)?.[0]).toEqual({ action: 'WEB_END', id });
    expect(vi.getTimerCount()).toBe(0);
  });
  it('starts once, sends one row per interval in sheet order, and keeps published results immutable', async () => {
    const h = fixture();
    await Promise.all([h.batch.start(), h.batch.start()]);
    expect(h.call.mock.calls).toEqual([
      [{ action: 'START', id, consentConfirmed: true, windowConfirmed: true }],
      [
        {
          action: 'SEND',
          id,
          entry: entries[0],
          consentConfirmed: true,
          windowConfirmed: true,
        },
      ],
    ]);
    const initial = h.current();
    await vi.advanceTimersByTimeAsync(delayMs - 1);
    expect(h.sent()).toEqual([2]);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.sent()).toEqual([2, 4]);
    await vi.runAllTimersAsync();
    await h.batch.start();
    expect(h.sent()).toEqual([2, 4, 7]);
    expect(h.current()).toMatchObject({
      status: 'Completed',
      current: null,
      error: '',
    });
    expect([...h.current()!.results]).toEqual([
      [2, 'ACCEPTED'],
      [4, 'ACCEPTED'],
      [7, 'ACCEPTED'],
    ]);
    expect([...initial!.results]).toEqual([[2, 'ACCEPTED']]);
  });
  it('does not claim a customer service window when using an approved template', async () => {
    const entry: CampaignEntry = {
      row: 2,
      phone: '14155550101',
      content: {
        type: 'template',
        template: {
          name: 'order_update',
          language: 'en_US',
          body: 'Your order {{1}} is ready.',
        },
        parameters: ['01234'],
      },
    };
    const h = fixture([], [entry]);
    await h.batch.start();
    expect(h.call.mock.calls).toEqual([
      [{ action: 'START', id, consentConfirmed: true, windowConfirmed: false }],
      [
        {
          action: 'SEND',
          id,
          entry,
          consentConfirmed: true,
          windowConfirmed: false,
        },
      ],
    ]);
  });
  it('honors backend suppression and prior attempts when the operator reviews again after a restart', async () => {
    const first = fixture();
    first.call
      .mockResolvedValueOnce(ok)
      .mockResolvedValueOnce({ kind: 'RESULT', result: 'UNKNOWN' });
    await first.batch.start();
    first.batch.close();
    const replacement = fixture([
      { row: 2, reason: 'PREVIOUS_ATTEMPT' },
      { row: 4, reason: 'OPTED_OUT' },
    ]);
    await replacement.batch.start();
    expect(replacement.sent()).toEqual([7]);
    expect([...replacement.current()!.results]).toEqual([
      [2, 'PREVIOUS_ATTEMPT'],
      [4, 'OPTED_OUT'],
      [7, 'ACCEPTED'],
    ]);
    expect(replacement.current()?.status).toBe('Completed');
  });
  it('makes no call when all entries are suppressed', async () => {
    const h = fixture(entries.map(({ row }) => ({ row, reason: 'OPTED_OUT' })));
    await h.batch.start();
    expect(h.call).not.toHaveBeenCalled();
  });
  it('records individual failures and newly opted-out recipients and moves on without retries', async () => {
    const h = fixture();
    h.call
      .mockResolvedValueOnce(ok)
      .mockResolvedValueOnce({ kind: 'RESULT', result: 'REJECTED' })
      .mockResolvedValueOnce({ kind: 'RESULT', result: 'OPTED_OUT' });
    await h.batch.start();
    await vi.runAllTimersAsync();
    expect(h.sent()).toEqual([2, 4, 7]);
    expect([...h.current()!.results]).toEqual([
      [2, 'REJECTED'],
      [4, 'OPTED_OUT'],
      [7, 'ACCEPTED'],
    ]);
    expect(h.current()?.status).toBe('Completed');
  });
  it.each(['UNKNOWN', 'RATE_LIMITED', 'AUTH_ERROR', 'TEMPLATE_ERROR'] as const)(
    'stops on %s without retrying or proceeding to another recipient',
    async (result) => {
      const h = fixture();
      h.call
        .mockResolvedValueOnce(ok)
        .mockResolvedValueOnce({ kind: 'RESULT', result });
      await h.batch.start();
      h.batch.resume();
      await h.batch.start();
      await vi.runAllTimersAsync();
      expect(h.current()).toMatchObject({
        status: 'Stopped',
        current: null,
        error: expect.any(String),
      });
      expect(h.current()?.error).not.toBe('');
      expect(h.current()?.results.get(2)).toBe(result);
      expect(h.sent()).toEqual([2]);
    },
  );
  it('turns a timed-out worker response into an unconfirmed row and never retries it', async () => {
    const sendMessage = vi
      .fn()
      .mockResolvedValueOnce(ok)
      .mockRejectedValueOnce(
        new DOMException('Private transport details', 'TimeoutError'),
      );
    vi.stubGlobal('chrome', { runtime: { sendMessage } });
    const h = fixture();
    h.call.mockImplementation(campaignCall('fixture-profile', 3));
    await h.batch.start();
    await vi.runAllTimersAsync();
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(h.sent()).toEqual([2]);
    expect(h.current()?.error).toBe(errors.UNAVAILABLE);
    expect(h.current()?.status).toBe('Stopped');
    expect(h.current()?.results.get(2)).toBe('UNKNOWN');
  });
  it('does not send on a failed Start grant', async () => {
    const h = fixture();
    h.call.mockResolvedValueOnce({ kind: 'ERROR', code: 'STALE' });
    await h.batch.start();
    await vi.runAllTimersAsync();
    expect(h.sent()).toEqual([]);
    expect(h.current()).toMatchObject({
      status: 'Stopped',
      current: null,
      error: errors.STALE,
    });
    expect(h.current()?.results.size).toBe(0);
  });
  it.each([
    'OFFLINE',
    'UNAVAILABLE',
    'STORAGE',
    'HOURS',
    'TAKEOVER',
    'PROFILE',
  ] as const)(
    'stops on %s and distinguishes lost acknowledgements from policy denials',
    async (code) => {
      const h = fixture();
      h.call
        .mockResolvedValueOnce(ok)
        .mockResolvedValueOnce({ kind: 'ERROR', code });
      await h.batch.start();
      await vi.runAllTimersAsync();
      expect(h.sent()).toEqual([2]);
      expect(h.current()).toMatchObject({
        status: 'Stopped',
        current: null,
        error: errors[code],
      });
      expect(h.current()?.results.get(2)).toBe(
        ['OFFLINE', 'UNAVAILABLE', 'STORAGE'].includes(code)
          ? 'UNKNOWN'
          : undefined,
      );
    },
  );
});

describe('reviewed WhatsApp Web batches', () => {
  it('reports a paused chat once and moves to the next approved row after the normal delay', async () => {
    const h = fixture([{ row: 2, reason: 'PREVIOUS_ATTEMPT' }], entries, true);
    const sendMessage = vi
      .fn()
      .mockResolvedValueOnce(ok)
      .mockResolvedValueOnce({ kind: 'RESULT', result: 'WEB_PAUSED' })
      .mockResolvedValueOnce({ kind: 'RESULT', result: 'WEB_SENT' })
      .mockResolvedValueOnce(ok);
    vi.stubGlobal('chrome', { runtime: { sendMessage } });
    h.call.mockImplementation(campaignCall('fixture-profile', 3, true));
    await h.batch.start();
    expect(h.current()).toMatchObject({ status: 'Running', error: '' });
    expect(h.current()?.results.get(4)).toBe('WEB_PAUSED');
    await vi.advanceTimersByTimeAsync(delayMs - 1);
    expect(h.sent()).toEqual([4]);
    await vi.runAllTimersAsync();
    expect(h.sent()).toEqual([4, 7]);
    expect([...h.current()!.results]).toEqual([
      [2, 'PREVIOUS_ATTEMPT'],
      [4, 'WEB_PAUSED'],
      [7, 'WEB_SENT'],
    ]);
    expect(h.current()?.status).toBe('Completed');
    expect(h.call).toHaveBeenLastCalledWith({ action: 'WEB_END', id });
  });
  it('keeps an unresolved takeover error terminal even in a Web batch', async () => {
    const h = fixture([], entries, true);
    h.call
      .mockResolvedValueOnce(ok)
      .mockResolvedValueOnce({ kind: 'ERROR', code: 'TAKEOVER' });
    await h.batch.start();
    await vi.runAllTimersAsync();
    expect(h.sent()).toEqual([2]);
    expect(h.current()).toMatchObject({
      status: 'Stopped',
      error: errors.TAKEOVER,
    });
  });
  it('stops if the API sender returns a Web-only pause result', async () => {
    const h = fixture();
    h.call
      .mockResolvedValueOnce(ok)
      .mockResolvedValueOnce({ kind: 'RESULT', result: 'WEB_PAUSED' });
    await h.batch.start();
    await vi.runAllTimersAsync();
    expect(h.sent()).toEqual([2]);
    expect(h.current()?.status).toBe('Stopped');
    expect(h.current()?.results.get(2)).toBe('UNKNOWN');
  });
  it('uses only Web commands, keeps literal text, skips protected rows and releases the tab once', async () => {
    const message: CampaignEntry = {
      row: 8,
      phone: '14155550104',
      content: {
        type: 'text',
        text: 'Hello {{Name}},\nYour order is ready. 📬',
      },
    };
    const h = fixture(
      [
        { row: 2, reason: 'OPTED_OUT' },
        { row: 7, reason: 'PREVIOUS_ATTEMPT' },
      ],
      [...entries, message],
      true,
    );
    const sendMessage = vi
      .fn()
      .mockResolvedValueOnce(ok)
      .mockResolvedValueOnce({ kind: 'RESULT', result: 'WEB_UNVERIFIED' })
      .mockResolvedValueOnce({ kind: 'RESULT', result: 'WEB_SENT' })
      .mockResolvedValueOnce(ok);
    vi.stubGlobal('chrome', { runtime: { sendMessage } });
    h.call.mockImplementation(campaignCall('fixture-profile', 3, true));
    await Promise.all([h.batch.start(), h.batch.start()]);
    expect(h.sent()).toEqual([4]);
    await vi.runAllTimersAsync();
    h.batch.close();
    const flags = { id, consentConfirmed: true, windowConfirmed: false };
    expect(sendMessage.mock.calls).toEqual(
      [
        { action: 'START', ...flags },
        { action: 'SEND', entry: entries[1], ...flags },
        { action: 'SEND', entry: message, ...flags },
        { action: 'WEB_END', id },
      ].map((command) => [
        {
          type: 'WEB_CAMPAIGN',
          profileId: 'fixture-profile',
          revision: 3,
          version: 1,
          command,
        },
      ]),
    );
    expect(h.current()?.status).toBe('Completed');
    expect([...h.current()!.results]).toEqual([
      [2, 'OPTED_OUT'],
      [7, 'PREVIOUS_ATTEMPT'],
      [4, 'WEB_UNVERIFIED'],
      [8, 'WEB_SENT'],
    ]);
  });
  it.each([
    'WEB_LOADING',
    'WEB_INTERACTION',
    'WEB_DRAFT',
    'WEB_INSERT',
    'WEB_CONTROL',
    'WEB_CHANGED',
  ] as const)(
    'records %s for the affected row and stops before the next recipient',
    async (code) => {
      const h = fixture([], entries, true);
      h.call
        .mockResolvedValueOnce(ok)
        .mockResolvedValueOnce({ kind: 'ERROR', code });
      await h.batch.start();
      await vi.runAllTimersAsync();
      expect(h.sent()).toEqual([2]);
      expect(h.current()).toMatchObject({
        status: 'Stopped',
        error: errors[code],
      });
      expect([...h.current()!.results]).toEqual([[2, code]]);
      expect(h.call).toHaveBeenLastCalledWith({ action: 'WEB_END', id });
    },
  );
  it.each(['WEB_BLOCKED', 'UNKNOWN', 'ACCEPTED'] as const)(
    'stops when a Web row reports %s and never tries another recipient',
    async (result) => {
      const h = fixture([], entries, true);
      h.call
        .mockResolvedValueOnce(ok)
        .mockResolvedValueOnce({ kind: 'RESULT', result });
      await h.batch.start();
      h.batch.resume();
      await vi.runAllTimersAsync();
      expect(h.sent()).toEqual([2]);
      expect(h.current()?.status).toBe('Stopped');
      expect(h.current()?.results.get(2)).toBe(
        result === 'ACCEPTED' ? 'UNKNOWN' : result,
      );
      expect(h.current()?.error).toMatch(/WhatsApp Web|outgoing message/);
      expect(h.call).toHaveBeenLastCalledWith({ action: 'WEB_END', id });
    },
  );
  it.each(['stop', 'close'] as const)(
    'releases immediately on %s during a pending grant',
    async (action) => {
      const h = fixture([], entries, true);
      const request = delayed();
      h.call.mockReturnValueOnce(request.response);
      const starting = h.batch.start();
      h.batch[action]();
      expect(h.call).toHaveBeenLastCalledWith({ action: 'WEB_END', id });
      request.finish(ok);
      await starting;
      await vi.runAllTimersAsync();
      h.batch.close();
      expect(h.sent()).toEqual([]);
      expect(h.call).toHaveBeenCalledTimes(2);
    },
  );
  it.each(['WEB_TAB', 'WEB_DRAFT', 'WEB_STOPPED', 'TAKEOVER'] as const)(
    'explains %s and makes no attempt after a denied grant',
    async (code) => {
      const h = fixture([], entries, true);
      h.call.mockResolvedValueOnce({ kind: 'ERROR', code });
      await h.batch.start();
      await vi.runAllTimersAsync();
      expect(h.current()).toMatchObject({
        status: 'Stopped',
        error: errors[code],
      });
      expect(h.sent()).toEqual([]);
      expect(h.call).toHaveBeenLastCalledWith({ action: 'WEB_END', id });
    },
  );
});

describe('campaign operator controls and in-flight requests', () => {
  it('cancels a pending Start when Stop wins the race', async () => {
    const h = fixture();
    const request = delayed();
    h.call.mockReturnValueOnce(request.response);
    const starting = h.batch.start();
    expect(h.current()?.status).toBe('Starting');
    h.batch.stop();
    request.finish(ok);
    await starting;
    await vi.runAllTimersAsync();
    expect(h.sent()).toEqual([]);
    expect(h.current()?.status).toBe('Stopped');
  });
  it('pauses during a send, records its result and waits a full interval after Resume', async () => {
    const h = fixture();
    const request = delayed();
    h.call.mockResolvedValueOnce(ok).mockReturnValueOnce(request.response);
    const starting = h.batch.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.current()).toMatchObject({ status: 'Running', current: 2 });
    h.batch.pause();
    request.finish(accepted);
    await starting;
    await vi.advanceTimersByTimeAsync(10 * delayMs);
    expect(h.current()).toMatchObject({ status: 'Paused', current: null });
    expect(h.current()?.results.get(2)).toBe('ACCEPTED');
    expect(h.sent()).toEqual([2]);
    h.batch.resume();
    h.batch.resume();
    await vi.advanceTimersByTimeAsync(delayMs - 1);
    expect(h.sent()).toEqual([2]);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.sent()).toEqual([2, 4]);
    h.batch.pause();
    await vi.runAllTimersAsync();
    expect(h.sent()).toEqual([2, 4]);
    h.batch.resume();
    await vi.runAllTimersAsync();
    expect(h.sent()).toEqual([2, 4, 7]);
  });
  it('never starts a parallel send when Resume happens before the first response', async () => {
    const h = fixture();
    const request = delayed();
    h.call.mockResolvedValueOnce(ok).mockReturnValueOnce(request.response);
    const starting = h.batch.start();
    await vi.advanceTimersByTimeAsync(0);
    h.batch.pause();
    h.batch.resume();
    await vi.advanceTimersByTimeAsync(10 * delayMs);
    expect(h.sent()).toEqual([2]);
    request.finish(accepted);
    await starting;
    await vi.runAllTimersAsync();
    expect(h.sent()).toEqual([2, 4, 7]);
  });
  it('waits for the current row after Stop and never sends another row', async () => {
    const h = fixture();
    const request = delayed();
    h.call.mockResolvedValueOnce(ok).mockReturnValueOnce(request.response);
    const starting = h.batch.start();
    await vi.advanceTimersByTimeAsync(0);
    h.batch.stop();
    expect(h.current()).toMatchObject({ status: 'Stopping', current: 2 });
    request.finish(accepted);
    await starting;
    h.batch.resume();
    await vi.runAllTimersAsync();
    expect(h.current()).toMatchObject({ status: 'Stopped', current: null });
    expect(h.current()?.results.get(2)).toBe('ACCEPTED');
    expect(h.sent()).toEqual([2]);
  });
  it('drops late callbacks after the campaign page closes', async () => {
    const h = fixture();
    const request = delayed();
    h.call.mockResolvedValueOnce(ok).mockReturnValueOnce(request.response);
    const starting = h.batch.start();
    await vi.advanceTimersByTimeAsync(0);
    const count = h.publish.mock.calls.length;
    h.batch.close();
    request.finish(accepted);
    await starting;
    await vi.runAllTimersAsync();
    expect(h.publish).toHaveBeenCalledTimes(count);
    expect(h.sent()).toEqual([2]);
  });
});
