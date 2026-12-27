import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { browserWebTransport as transport } from '../src/background/web-transport.js';
import type { WebRow } from '../src/messaging/web-row.js';

const phone = '12025550101';
const route = 'https://web.whatsapp.com/send?phone=' + phone;
const owner = { documentId: crypto.randomUUID(), page: 12 };
const old = { documentKey: crypto.randomUUID(), state: 'OK', matches: false };
const ready = { documentKey: crypto.randomUUID(), state: 'OK', matches: true };
const waiting = { ...ready, state: 'WAIT' };

function simulate() {
  const target = { tab: 7, documentKey: old.documentKey };
  const tab = {
    id: target.tab,
    url: 'https://web.whatsapp.com/',
    active: true,
    pendingUrl: '',
    discarded: false,
    frozen: false,
  };
  const query = vi.fn(async () => [tab]);
  const update = vi.fn(async () => {
    tab.active = true;
    return tab;
  });
  const getContexts = vi.fn(async () => [owner]);
  const sendMessage = vi
    .fn<
      (
        _id: number,
        row: WebRow,
        options: { frameId: number },
      ) => Promise<unknown>
    >()
    .mockResolvedValueOnce(old)
    .mockResolvedValue(waiting);
  vi.stubGlobal('chrome', {
    tabs: { query, update, sendMessage },
    runtime: { getContexts },
  });
  const current = vi.fn(() => true);
  const navigate = (initial = true) =>
    transport.navigate(target, phone, initial, current, owner);
  return {
    navigate,
    target,
    tab,
    query,
    update,
    getContexts,
    sendMessage,
    current,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('campaign navigation', () => {
  it('waits through pending navigation, the old page, a missing listener and a slow splash screen', async () => {
    const { tab, target, update, sendMessage, navigate } = simulate();
    tab.active = false; // The operator is still on the campaign page at Start.
    update.mockImplementationOnce(async () => {
      tab.active = true;
      tab.pendingUrl = route;
      return tab;
    });
    sendMessage
      .mockResolvedValueOnce(old)
      .mockRejectedValueOnce(new Error('No listener'));
    const result = navigate();
    await vi.advanceTimersByTimeAsync(500);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    tab.pendingUrl = '';
    await vi.advanceTimersByTimeAsync(30_000);
    expect(target.documentKey).toBe(old.documentKey);
    sendMessage.mockResolvedValueOnce(ready);
    await vi.advanceTimersByTimeAsync(250);
    expect(await result).toBe('OK');
    expect(target.documentKey).toBe(ready.documentKey);
    expect(update).toHaveBeenCalledExactlyOnceWith(target.tab, {
      active: true,
      url: route,
    });
    expect(
      sendMessage.mock.calls
        .slice(1)
        .every(
          ([id, row, options]) =>
            id === target.tab &&
            row.type === 'WEB_PROBE' &&
            row.phone === phone &&
            options.frameId === 0,
        ),
    ).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ['draft', { ...ready, state: 'DRAFT' }, 'WEB_DRAFT'],
    ['interruption', { ...ready, state: 'INTERRUPTED' }, 'WEB_STOPPED'],
    ['operator action', { ...ready, state: 'INTERACTION' }, 'WEB_INTERACTION'],
    ['mismatched route', { ...ready, matches: false }, 'WEB_CHANGED'],
    [
      'replacement document',
      { ...ready, documentKey: crypto.randomUUID() },
      'WEB_CHANGED',
    ],
    ['previous document', old, 'WEB_CHANGED'],
    ['invalid probe', { ...ready, state: 'BROKEN' }, 'WEB_STOPPED'],
  ] as const)(
    'stops on %s after pinning a waiting document',
    async (_case, response, expected) => {
      const { navigate, target, sendMessage } = simulate();
      sendMessage
        .mockResolvedValueOnce(waiting)
        .mockResolvedValueOnce(response);
      const result = navigate();
      await vi.advanceTimersByTimeAsync(500);
      expect(await result).toBe(expected);
      expect(target.documentKey).toBe(old.documentKey);
      expect(sendMessage).toHaveBeenCalledTimes(3);
    },
  );

  it.each([
    'inactive',
    'second tab',
    'frozen',
    'pending navigation',
    'missing owner',
    'cancelled',
  ])('aborts while loading when %s', async (reason) => {
    const { navigate, target, tab, query, getContexts, current, sendMessage } =
      simulate();
    const result = navigate();
    await vi.advanceTimersByTimeAsync(250);
    if (reason === 'inactive') tab.active = false;
    if (reason === 'second tab')
      query.mockResolvedValue([tab, { ...tab, id: 9 }]);
    if (reason === 'frozen') tab.frozen = true;
    if (reason === 'pending navigation') tab.pendingUrl = route;
    if (reason === 'missing owner') getContexts.mockResolvedValue([]);
    if (reason === 'cancelled') current.mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(250);
    expect(await result).toBe(
      reason === 'cancelled' ? 'WEB_STOPPED' : 'WEB_TAB',
    );
    expect(target.documentKey).toBe(old.documentKey);
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(getContexts).toHaveBeenCalledWith({
      documentIds: [owner.documentId],
      tabIds: [owner.page],
    });
  });

  it('rechecks owner and tab after the ready response', async () => {
    const { navigate, target, getContexts, sendMessage } = simulate();
    sendMessage.mockImplementationOnce(async () => {
      getContexts.mockResolvedValue([]);
      return ready;
    });
    const result = navigate();
    await vi.advanceTimersByTimeAsync(250);
    expect(await result).toBe('WEB_TAB');
    expect(target.documentKey).toBe(old.documentKey);
  });

  it('honors cancellation during a probe even when the reply is ready', async () => {
    const { navigate, target, current, sendMessage } = simulate();
    sendMessage.mockImplementationOnce(async () => {
      current.mockReturnValue(false);
      return ready;
    });
    const result = navigate();
    await vi.advanceTimersByTimeAsync(250);
    expect(await result).toBe('WEB_STOPPED');
    expect(target.documentKey).toBe(old.documentKey);
  });

  it('protects a draft that appeared on the old page while navigating', async () => {
    const { navigate, target, sendMessage } = simulate();
    sendMessage.mockResolvedValueOnce({ ...old, state: 'DRAFT' });
    const result = navigate();
    await vi.advanceTimersByTimeAsync(250);
    expect(await result).toBe('WEB_DRAFT');
    expect(target.documentKey).toBe(old.documentKey);
  });

  it.each(['splash', 'stalled listener'])(
    'bounds %s without reopening the row or staging',
    async (reason) => {
      const { navigate, target, sendMessage, update } = simulate();
      if (reason === 'stalled listener')
        sendMessage.mockReturnValue(new Promise<never>(() => {}));
      const result = navigate();
      await vi.advanceTimersByTimeAsync(45_000);
      expect(await result).toBe('WEB_LOADING');
      expect(target.documentKey).toBe(old.documentKey);
      expect(update).toHaveBeenCalledTimes(1);
      expect(
        sendMessage.mock.calls.every(([, row]) => row.type === 'WEB_PROBE'),
      ).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('does not navigate away from an existing draft or inactive subsequent tab', async () => {
    const { navigate, sendMessage, update, tab } = simulate();
    sendMessage.mockReset().mockResolvedValue({ ...old, state: 'DRAFT' });
    expect(await navigate()).toBe('WEB_DRAFT');
    tab.active = false;
    expect(await navigate(false)).toBe('WEB_TAB');
    expect(update).not.toHaveBeenCalled();
  });

  it('bounds an unresponsive preflight before any navigation', async () => {
    const { navigate, sendMessage, update } = simulate();
    sendMessage.mockReset().mockReturnValue(new Promise<never>(() => {}));
    const result = navigate();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await result).toBe('WEB_TAB');
    expect(update).not.toHaveBeenCalled();
  });
});

describe('campaign side effects', () => {
  it('identifies the chat without exposing text or replaying an unresponsive request', async () => {
    const { target, sendMessage } = simulate();
    sendMessage.mockReset().mockReturnValue(new Promise<never>(() => {}));
    const attempt = crypto.randomUUID();
    const result = transport.identify(target, attempt, phone);
    await vi.advanceTimersByTimeAsync(25_000);
    expect(await result).toEqual({ state: 'BLOCKED' });
    expect(sendMessage).toHaveBeenCalledOnce();
    expect(sendMessage.mock.calls[0]?.[1]).toEqual({
      type: 'WEB_IDENTIFY',
      documentKey: target.documentKey,
      phone,
      attempt,
    });
  });
  it('does not stage twice or commit after a stalled insertion', async () => {
    const { target, sendMessage } = simulate();
    sendMessage.mockReset().mockReturnValue(new Promise<never>(() => {}));
    const result = transport.stage(target, crypto.randomUUID(), phone, 'Test');
    await vi.advanceTimersByTimeAsync(25_000);
    expect(await result).toEqual({ state: 'BLOCKED' });
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage.mock.calls[0]?.[1].type).toBe('WEB_STAGE');
  });

  it('reports uncertainty on a stalled commit and never retries', async () => {
    const { target, sendMessage } = simulate();
    sendMessage.mockReset().mockReturnValue(new Promise<never>(() => {}));
    const result = transport.commit(target, crypto.randomUUID());
    await vi.advanceTimersByTimeAsync(8_000);
    expect(await result).toBe('UNKNOWN');
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage.mock.calls[0]?.[1].type).toBe('WEB_COMMIT');
  });
});
