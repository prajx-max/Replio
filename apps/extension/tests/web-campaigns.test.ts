import { describe, it, expect, vi } from 'vitest';
import { createHarness, extensionId, trustedSender } from './helpers.js';
import { defaultSettings } from '../src/background/mock-profile.js';
import { WebCampaigns } from '../src/background/web-campaigns.js';
import { LiveController } from '../src/background/live-controller.js';
import { createMessageRouter } from '../src/background/message-router.js';
import { readWebDiagnostics } from '../src/background/web-diagnostics.js';
import type { WebTransport } from '../src/background/web-transport.js';
import {
  type request,
  campaignRouter,
} from '../src/background/campaign-router.js';
import { hash } from '../src/content/whatsapp/chat-metadata.js';
import { WebIdentityMemory } from '../src/background/web-identity.js';
import { opaquePeerHash } from '../src/messaging/web-identity.js';

const profileId = defaultSettings().activeProfileId;
const owner = {
  ...trustedSender,
  url: 'chrome-extension://' + extensionId + '/options.html?campaigns',
  documentId: 'fixture',
  tab: { id: 12 },
};
const entry = {
  row: 2,
  phone: '12025550101',
  content: { type: 'text', text: 'Your personal update.\nLine two 👋' },
};
const other = { ...entry, row: 3, phone: '12025550102' };
const reviewed = { action: 'WEB_REVIEW', entries: [entry] };
const start = (id: string) => ({
  action: 'START',
  id,
  consentConfirmed: true,
  windowConfirmed: false,
});
const send = (id: string, row = entry) => ({
  ...start(id),
  action: 'SEND',
  entry: row,
});
const ok = { kind: 'OK' };
const stopped = { kind: 'ERROR', code: 'WEB_STOPPED' };
const envelope = (command: unknown) => ({
  type: 'WEB_CAMPAIGN',
  version: 1,
  profileId,
  revision: 0,
  command,
});

function harness() {
  const { repository, local, session } = createHarness();
  const transport = {
    acquire: vi
      .fn<WebTransport['acquire']>()
      .mockResolvedValue({ tab: 7, documentKey: crypto.randomUUID() }),
    navigate: vi.fn<WebTransport['navigate']>().mockResolvedValue('OK'),
    active: vi.fn<WebTransport['active']>().mockResolvedValue(true),
    identify: vi.fn<WebTransport['identify']>(
      async (_target, _attempt, phone) => ({
        state: 'READY' as const,
        identity: { title: '+' + phone, id: phone + '@c.us' },
      }),
    ),
    stage: vi.fn<WebTransport['stage']>(async (_target, _attempt, phone) => ({
      state: 'READY' as const,
      identity: { title: '+' + phone, id: phone + '@c.us' },
    })),
    commit: vi.fn<WebTransport['commit']>().mockResolvedValue('SENT'),
    release: vi.fn<WebTransport['release']>(),
  };
  const backend = vi.fn<typeof request>().mockResolvedValue({ kind: 'OK' });
  const restart = () =>
    new WebCampaigns(
      repository,
      local,
      extensionId,
      transport,
      session,
      backend,
    );
  const worker = restart();
  const run = (command: unknown) => worker.handle(envelope(command), owner);
  const prepare = async (entries = [entry]) => {
    const review = await run({ ...reviewed, entries });
    if (review.kind !== 'REVIEW') throw new Error('No review');
    expect(await run(start(review.review.id))).toEqual(ok);
    return review.review.id;
  };
  return {
    worker,
    local,
    repository,
    transport,
    backend,
    run,
    prepare,
    restart,
    session,
  };
}

describe('Reviewed Web campaigns', () => {
  it('does not expose the Business verification tool in the standard build', async () => {
    const h = harness();
    const review = await h.run(reviewed);
    if (review.kind !== 'REVIEW') throw new Error('No review');
    expect(
      await h.run({ ...send(review.review.id), action: 'WEB_VERIFY' }),
    ).toEqual({
      kind: 'ERROR',
      code: 'INVALID',
    });
    expect(h.transport.acquire).not.toHaveBeenCalled();
  });
  it('learns a verified peer and uses it across worker restart without exposing draft text during identification', async () => {
    const h = harness();
    const identity = { title: 'Example contact', id: '123456789@lid' };
    const first = await h.prepare();
    h.transport.identify.mockResolvedValueOnce({
      state: 'READY',
      identity,
      detail: 'CONTACT_INFO',
    });
    h.transport.stage.mockResolvedValueOnce({
      state: 'READY',
      identity,
      detail: 'CONTACT_INFO',
    });
    h.transport.commit.mockResolvedValueOnce({
      state: 'SENT',
      peer: identity.id,
    });
    expect(await h.run(send(first))).toEqual({
      kind: 'RESULT',
      result: 'WEB_SENT',
    });
    const memory = await WebIdentityMemory.open(h.session, profileId, 7);
    const hint = await memory.hint(entry.phone);
    expect(hint?.peerHash).toBe(await opaquePeerHash(hint!.salt, identity.id));
    expect(JSON.stringify(h.session.values)).not.toContain(identity.id);
    const second = {
      ...entry,
      content: { type: 'text', text: 'New reviewed update' },
    };
    const worker = h.restart();
    const run = (command: unknown) => worker.handle(envelope(command), owner);
    const review = await run({ ...reviewed, entries: [second] });
    if (review.kind !== 'REVIEW') throw new Error('Missing new review');
    const { id } = review.review;
    expect(await run(start(id))).toEqual(ok);
    h.transport.identify.mockResolvedValueOnce({
      state: 'READY',
      identity,
      detail: 'KNOWN_PEER',
    });
    h.transport.stage.mockResolvedValueOnce({
      state: 'READY',
      identity,
      detail: 'KNOWN_PEER',
    });
    expect(await run(send(id, second))).toEqual({
      kind: 'RESULT',
      result: 'WEB_SENT',
    });
    expect(h.transport.identify.mock.calls.at(-1)?.[3]).toEqual(hint);
    expect(h.transport.stage.mock.calls.at(-1)?.[3]).toBe(second.content.text);
    expect(await memory.hint(entry.phone)).toEqual(hint);
    expect(h.transport.commit).toHaveBeenCalledTimes(2);
  });
  it.each(['no hint', 'wrong peer', 'expired after identification'] as const)(
    'never stages a claimed saved identity without current worker proof: %s',
    async (scenario) => {
      const h = harness();
      const memory = await WebIdentityMemory.open(h.session, profileId, 7);
      const peer = '123456789@lid';
      if (scenario !== 'no hint') await memory.learn(entry.phone, peer);
      const id = await h.prepare([entry, other]);
      h.transport.identify.mockImplementationOnce(async () => {
        if (scenario === 'expired after identification') {
          // Date.now is the expiry authority for the session cache.
          const original = Date.now();
          const now = vi
            .spyOn(Date, 'now')
            .mockReturnValue(original + 24 * 60 * 60 * 1000 + 1);
          try {
            expect(await memory.hint(entry.phone)).toBeUndefined();
          } finally {
            now.mockRestore();
          }
        }
        return {
          state: 'READY',
          detail: 'KNOWN_PEER',
          identity: {
            title: 'Example contact',
            id: scenario === 'wrong peer' ? '987654321@lid' : peer,
          },
        };
      });
      expect(await h.run(send(id))).toEqual({
        kind: 'RESULT',
        result: 'WEB_UNVERIFIED',
      });
      expect(h.transport.stage).not.toHaveBeenCalled();
      expect(h.transport.commit).not.toHaveBeenCalled();
      expect(await h.run(send(id, other))).toEqual({
        kind: 'RESULT',
        result: 'WEB_SENT',
      });
      expect(h.transport.commit).toHaveBeenCalledOnce();
    },
  );
  it('learns a newly exposed peer only after a confirmed first send to a directly verified contact', async () => {
    const h = harness();
    const identity = { title: 'New contact', id: 'New contact' };
    h.transport.identify.mockResolvedValueOnce({
      state: 'READY',
      identity,
      detail: 'CONTACT_INFO',
    });
    h.transport.stage.mockResolvedValueOnce({
      state: 'READY',
      identity,
      detail: 'CONTACT_INFO',
    });
    h.transport.commit.mockResolvedValueOnce({
      state: 'SENT',
      peer: '555555555@lid',
    });
    const id = await h.prepare();
    expect(await h.run(send(id))).toEqual({
      kind: 'RESULT',
      result: 'WEB_SENT',
    });
    const memory = await WebIdentityMemory.open(h.session, profileId, 7);
    const hint = await memory.hint(entry.phone);
    expect(hint?.peerHash).toBe(
      await opaquePeerHash(hint!.salt, '555555555@lid'),
    );
  });
  it('does not create a remembered identity if a directly verified row never sends', async () => {
    const h = harness();
    const identity = { title: 'Example contact', id: '123456789@lid' };
    const id = await h.prepare();
    h.transport.identify.mockResolvedValueOnce({
      state: 'READY',
      identity,
      detail: 'CONTACT_INFO',
    });
    h.transport.stage.mockResolvedValueOnce({
      state: 'BLOCKED',
      reason: 'WEB_CHANGED',
    });
    expect(await h.run(send(id))).toEqual({
      kind: 'ERROR',
      code: 'WEB_CHANGED',
    });
    expect(h.transport.commit).not.toHaveBeenCalled();
    const memory = WebIdentityMemory.open(h.session, profileId, 7);
    expect(await memory.hint(entry.phone)).toBeUndefined();
  });
  it('reports a reserved tab only after Start and blocks stale reconnect requests until release', async () => {
    const h = harness();
    const reconnect = vi.fn(async () => undefined);
    const live = new LiveController(h.repository, h.local, {
      send: vi.fn(),
      notify: vi.fn(),
      reconnect,
    });
    const route = createMessageRouter(
      h.repository,
      h.session,
      extensionId,
      live,
      undefined,
      () => h.worker.tabOwnerProfile,
    );
    const status = () =>
      route({ type: 'GET_STATE', version: 1 }, trustedSender);
    const reset = () =>
      route({ type: 'RECONNECT_WHATSAPP', version: 1 }, trustedSender);
    const review = await h.run(reviewed);
    if (review.kind !== 'REVIEW') throw new Error('No review');
    expect(await status()).toMatchObject({
      state: { adapterStatus: 'WAITING' },
    });
    expect(await h.run(start(review.review.id))).toEqual(ok);
    expect(await status()).toMatchObject({
      state: { adapterStatus: 'CAMPAIGN', live: null },
    });
    expect(await reset()).toEqual({ ok: false, error: 'CAMPAIGN_ACTIVE' });
    expect(reconnect).not.toHaveBeenCalled();
    expect(h.restart().tabOwnerProfile).toBeUndefined();
    h.transport.identify.mockResolvedValueOnce({
      state: 'UNVERIFIED',
      reason: 'WEB_NO_NUMBER',
      detail: 'PANEL_NOT_FOUND',
    });
    expect(await h.run(send(review.review.id))).toEqual({
      kind: 'RESULT',
      result: 'WEB_NO_NUMBER',
    });
    expect(await reset()).toMatchObject({
      ok: true,
      state: { adapterStatus: 'WAITING' },
    });
    expect(reconnect).toHaveBeenCalledOnce();
    expect(h.transport.commit).not.toHaveBeenCalled();
  });
  it('does not advertise another business’s campaign in the current profile', async () => {
    const h = harness();
    await h.prepare();
    const route = createMessageRouter(
      h.repository,
      h.session,
      extensionId,
      undefined,
      undefined,
      () => h.worker.tabOwnerProfile,
    );
    const profile = defaultSettings().profiles[0]!;
    await h.repository.update((settings) => ({
      ...settings,
      activeProfileId: 'other-business',
      profiles: [profile, { ...profile, id: 'other-business' }],
    }));
    expect(h.worker.tabOwnerProfile).toBe(profileId);
    expect(
      await route({ type: 'GET_STATE', version: 1 }, trustedSender),
    ).toMatchObject({
      state: { adapterStatus: 'WAITING' },
    });
    h.worker.cancel();
    expect(h.worker.tabOwnerProfile).toBeUndefined();
  });
  it('retains only row and status codes after release, isolated to the active business even after worker restart', async () => {
    const h = harness();
    const id = await h.prepare([entry, other]);
    h.transport.identify
      .mockResolvedValueOnce({
        state: 'UNVERIFIED',
        reason: 'WEB_NO_NUMBER',
        detail: 'PANEL_NOT_FOUND',
      })
      .mockResolvedValueOnce({
        state: 'READY',
        identity: { title: 'Confidential Contact', id: '0123456789@lid' },
        detail: 'CONTACT_INFO',
      });
    h.transport.stage.mockResolvedValueOnce({
      state: 'READY',
      identity: { title: 'Confidential Contact', id: '0123456789@lid' },
    });
    await h.run(send(id));
    await h.run(send(id, other));
    expect(h.transport.release).toHaveBeenCalledOnce();
    const expected = [
      { row: 2, code: 'WEB_NO_NUMBER', detail: 'PANEL_NOT_FOUND' },
      { row: 3, code: 'WEB_SENT', detail: 'CONTACT_INFO' },
    ];
    expect(
      h.session.values['replio.webCampaignDiagnostics.v1.' + profileId],
    ).toEqual(expected);
    const saved = JSON.stringify(h.session.values);
    expect(saved).not.toContain('Confidential Contact');
    expect(saved).not.toContain('0123456789@lid');
    expect(saved).not.toContain(other.phone);
    const restart = createMessageRouter(h.repository, h.session, extensionId);
    const state = () =>
      restart({ type: 'GET_STATE', version: 1 }, trustedSender);
    expect(await state()).toMatchObject({
      ok: true,
      state: { webCampaign: expected },
    });
    const profile = defaultSettings().profiles[0]!;
    await h.repository.update((settings) => ({
      ...settings,
      activeProfileId: 'other-business',
      profiles: [profile, { ...profile, id: 'other-business' }],
    }));
    expect(await state()).toMatchObject({
      ok: true,
      state: { webCampaign: [] },
    });
    expect(await h.restart().handle(envelope(send(id)), owner)).toEqual(
      stopped,
    );
    expect(h.transport.commit).toHaveBeenCalledOnce();
  });
  it('keeps a bounded history for the latest Start and rejects untrusted diagnostics', async () => {
    const h = harness();
    const entries = Array.from({ length: 6 }, (_, i) => ({
      ...entry,
      row: i + 2,
      phone: '1202555010' + i,
    }));
    const id = await h.prepare(entries);
    h.transport.identify.mockResolvedValue({
      state: 'UNVERIFIED',
      detail: 'NUMBER_MISMATCH',
    });
    for (const item of entries) await h.run(send(id, item));
    const read = () => readWebDiagnostics(h.session, profileId);
    expect((await read()).map((x) => x.row)).toEqual([3, 4, 5, 6, 7]);
    const nextId = await h.prepare();
    expect(await read()).toEqual([]);
    h.transport.navigate.mockResolvedValueOnce('WEB_LOADING');
    await h.run(send(nextId));
    expect(await read()).toEqual([
      { row: 2, code: 'WEB_LOADING', detail: null },
    ]);
    const key = Object.keys(h.session.values)[0]!;
    h.session.values[key] = [
      { row: 2, code: 'WEB_LOADING', detail: 'private string' },
    ];
    expect(await read()).toEqual([]);
    h.session.values[key] = [
      { row: 2, code: 'WEB_LOADING', detail: null, phone: entry.phone },
    ];
    expect(await read()).toEqual([]);
    vi.spyOn(h.session, 'get').mockRejectedValueOnce(
      new Error('Session unavailable'),
    );
    expect(await read()).toEqual([]);
  });
  it('never blocks or retries a send when its diagnostic storage is unavailable', async () => {
    const h = harness();
    vi.spyOn(h.session, 'set')
      .mockRejectedValueOnce(new Error('Quota'))
      .mockReturnValueOnce(new Promise<void>(() => {}));
    const id = await h.prepare();
    expect(await h.run(send(id))).toEqual({
      kind: 'RESULT',
      result: 'WEB_SENT',
    });
    expect(h.transport.commit).toHaveBeenCalledOnce();
    expect(await h.run(reviewed)).toMatchObject({
      review: { skipped: [{ row: 2, reason: 'PREVIOUS_ATTEMPT' }] },
    });
    expect(h.session.set).toHaveBeenCalledTimes(2);
  });
  it('does not authorize Web sends via auto-reply, another page, another business, or an unchecked review', async () => {
    const h = harness();
    for (const sender of [
      trustedSender,
      { ...owner, frameId: 1 },
      { ...owner, documentId: '' },
      { ...owner, url: 'https://web.whatsapp.com/' },
    ]) {
      expect(await h.worker.handle(envelope(reviewed), sender)).toMatchObject({
        code: 'PROFILE',
      });
    }
    expect(
      await h.worker.handle(
        { ...envelope(reviewed), profileId: 'second' },
        owner,
      ),
    ).toMatchObject({ code: 'PROFILE' });
    expect(await h.run({ ...reviewed, entries: [entry, entry] })).toMatchObject(
      { code: 'INVALID' },
    );
    const result = await h.run(reviewed);
    if (result.kind !== 'REVIEW') throw new Error('Missing review');
    const { id } = result.review;
    expect(
      await h.run({ ...start(id), consentConfirmed: false }),
    ).toMatchObject({ code: 'INVALID' });
    expect(
      await h.worker.handle(envelope(start(id)), {
        ...owner,
        documentId: 'new',
      }),
    ).toEqual(stopped);
    expect(await h.run(send(id))).toEqual(stopped);
    expect(h.transport.acquire).not.toHaveBeenCalled();
    expect(h.transport.commit).not.toHaveBeenCalled();
  });
  it('binds both the exact text and the ordered recipient list before navigating', async () => {
    for (const replacement of [
      other,
      { ...entry, phone: other.phone },
      { ...entry, content: { type: 'text', text: 'Changed' } },
    ]) {
      const h = harness();
      const id = await h.prepare([entry, other]);
      expect(await h.run(send(id, replacement))).toEqual(stopped);
      expect(h.transport.navigate).not.toHaveBeenCalled();
      expect(h.transport.release).toHaveBeenCalledOnce();
    }
  });
  it('stops on an incomplete destination without staging or reserving a send', async () => {
    const h = harness();
    const id = await h.prepare([entry, other]);
    h.transport.navigate.mockResolvedValueOnce('WEB_LOADING');
    expect(await h.run(send(id))).toEqual({
      kind: 'ERROR',
      code: 'WEB_LOADING',
    });
    expect(h.transport.navigate.mock.calls[0]?.[4]).toEqual({
      page: owner.tab.id,
      documentId: owner.documentId,
    });
    expect(h.transport.stage).not.toHaveBeenCalled();
    expect(h.transport.commit).not.toHaveBeenCalled();
    expect(h.transport.release).toHaveBeenCalledOnce();
    expect(await h.run(send(id, other))).toEqual(stopped);
    expect(await h.run(reviewed)).toMatchObject({ review: { skipped: [] } });
  });
  it('reports a draft that appeared while staging and cancels the batch without a click', async () => {
    const h = harness();
    const id = await h.prepare([entry, other]);
    h.transport.stage.mockResolvedValueOnce({
      state: 'BLOCKED',
      reason: 'WEB_DRAFT',
    });
    expect(await h.run(send(id))).toEqual({ kind: 'ERROR', code: 'WEB_DRAFT' });
    expect(h.transport.commit).not.toHaveBeenCalled();
    expect(h.transport.release).toHaveBeenCalledOnce();
    expect(await h.run(send(id, other))).toEqual(stopped);
    expect(await h.run(reviewed)).toMatchObject({ review: { skipped: [] } });
  });
  it('skips an unverified chat and continues with the next exact text without any backend', async () => {
    const h = harness();
    const id = await h.prepare([entry, other]);
    expect(h.worker.owns(7)).toBe(true);
    h.transport.identify.mockResolvedValueOnce({ state: 'UNVERIFIED' });
    expect(await h.run(send(id))).toMatchObject({ result: 'WEB_UNVERIFIED' });
    expect(h.transport.commit).not.toHaveBeenCalled();
    expect(await h.run(send(id, other))).toMatchObject({ result: 'WEB_SENT' });
    expect(h.transport.stage).toHaveBeenCalledOnce();
    expect(h.transport.stage.mock.calls[0]?.slice(2)).toEqual([
      other.phone,
      other.content.text,
    ]);
    expect(h.transport.commit).toHaveBeenCalledOnce();
    expect(h.worker.owns(7)).toBe(false);
    expect(h.backend).not.toHaveBeenCalled();
    expect(JSON.stringify(h.local.values)).not.toContain(other.phone);
    expect(JSON.stringify(h.local.values)).not.toContain(
      'Your personal update',
    );
  });
  it('rechecks campaign authority after waiting for a missing contact number', async () => {
    const h = harness();
    const id = await h.prepare([entry, other]);
    h.transport.identify.mockImplementationOnce(async () => {
      h.worker.cancel();
      return { state: 'UNVERIFIED', reason: 'WEB_NO_NUMBER' };
    });
    expect(await h.run(send(id))).toEqual(stopped);
    expect(await h.run(send(id, other))).toEqual(stopped);
    expect(h.transport.navigate).toHaveBeenCalledOnce();
    expect(h.transport.stage).not.toHaveBeenCalled();
    expect(h.transport.commit).not.toHaveBeenCalled();
    expect(h.transport.release).toHaveBeenCalledOnce();
  });
  it('reports two saved chats missing a phone and does not interrupt the next verified row', async () => {
    const h = harness();
    const third = { ...other, row: 4, phone: '12025550103' };
    const id = await h.prepare([entry, other, third]);
    for (const row of [entry, other]) {
      h.transport.identify.mockResolvedValueOnce({
        state: 'UNVERIFIED',
        reason: 'WEB_NO_NUMBER',
      });
      expect(await h.run(send(id, row))).toEqual({
        kind: 'RESULT',
        result: 'WEB_NO_NUMBER',
      });
      expect(h.transport.commit).not.toHaveBeenCalled();
    }
    expect(await h.run(send(id, third))).toEqual({
      kind: 'RESULT',
      result: 'WEB_SENT',
    });
    expect(h.transport.commit).toHaveBeenCalledOnce();
    expect(h.transport.release).toHaveBeenCalledOnce();
  });
  it('stores a claim before a failed click response and cannot resume or retry on restart', async () => {
    const h = harness();
    const id = await h.prepare([entry, other]);
    h.transport.commit.mockRejectedValueOnce(
      new Error('Lost the message port'),
    );
    expect(await h.run(send(id))).toMatchObject({ result: 'UNKNOWN' });
    expect(await h.run(send(id, other))).toEqual(stopped);
    const restarted = h.restart();
    expect(await restarted.handle(envelope(send(id)), owner)).toEqual(stopped);
    expect(await restarted.handle(envelope(reviewed), owner)).toMatchObject({
      review: { skipped: [{ row: 2, reason: 'PREVIOUS_ATTEMPT' }] },
    });
    expect(h.transport.commit).toHaveBeenCalledOnce();
  });
  it.each([
    'stop',
    'settings',
    'owner removed',
    'WhatsApp replaced',
    'hidden',
    'storage failure',
  ])('blocks a pending click on %s', async (reason) => {
    const h = harness();
    const id = await h.prepare();
    h.transport.stage.mockImplementationOnce(async () => {
      if (reason === 'stop')
        expect(await h.run({ action: 'WEB_END', id })).toEqual(ok);
      if (reason === 'settings')
        await h.repository.update((s) => ({ ...s, enabled: false }));
      if (reason === 'owner removed') h.worker.cancel(12);
      if (reason === 'WhatsApp replaced') h.worker.cancel(7);
      if (reason === 'hidden') h.transport.active.mockResolvedValue(false);
      if (reason === 'storage failure')
        vi.spyOn(h.local, 'set').mockRejectedValueOnce(new Error('Quota'));
      return {
        state: 'READY',
        identity: { id: entry.phone + '@c.us', title: '+' + entry.phone },
      };
    });
    expect(await h.run(send(id))).toMatchObject({ kind: 'ERROR' });
    expect(h.transport.commit).not.toHaveBeenCalled();
    expect(h.transport.release).toHaveBeenCalledOnce();
  });
  it.each(['phone', 'title', 'peer'])(
    'skips a held chat by %s before typing and continues only with the next row',
    async (source) => {
      const h = harness();
      const salt = 'fixture';
      const key =
        source === 'phone'
          ? entry.phone
          : source === 'title'
            ? 'Held contact'
            : '123@lid';
      const chatKey = await hash(salt + ':' + profileId + ':' + key);
      h.local.values['assistant.hashSalt.v1'] = salt;
      await h.repository.update((s) => ({
        ...s,
        takeovers: { [chatKey]: { chatKey, profileId, pausedAt: Date.now() } },
      }));
      const run = (command: unknown) =>
        h.worker.handle({ ...envelope(command), revision: 1 }, owner);
      const review = await run({ ...reviewed, entries: [entry, other] });
      if (review.kind !== 'REVIEW') throw new Error('Missing review');
      const { id } = review.review;
      await run(start(id));
      if (source !== 'phone')
        h.transport.identify.mockResolvedValueOnce({
          state: 'READY',
          identity: { id: '123@lid', title: 'Held contact' },
        });
      expect(await run(send(id))).toEqual({
        kind: 'RESULT',
        result: 'WEB_PAUSED',
      });
      expect(h.transport.navigate).toHaveBeenCalledTimes(
        source === 'phone' ? 0 : 1,
      );
      expect(h.transport.stage).not.toHaveBeenCalled();
      expect(h.transport.commit).not.toHaveBeenCalled();
      expect(await run(send(id, other))).toMatchObject({ result: 'WEB_SENT' });
      expect(h.transport.stage).toHaveBeenCalledOnce();
      expect(h.transport.stage.mock.calls[0]?.[2]).toBe(other.phone);
      expect(h.transport.commit).toHaveBeenCalledOnce();
      expect((await h.repository.load()).takeovers[chatKey]).toBeDefined();
      expect(await run({ ...reviewed, entries: [entry, other] })).toMatchObject(
        {
          review: { skipped: [{ row: other.row, reason: 'PREVIOUS_ATTEMPT' }] },
        },
      );
    },
  );
  it('keeps three previous attempts, skips the fourth saved chat and processes the last three once after restart', async () => {
    const h = harness();
    const entries = Array.from({ length: 7 }, (_, i) => ({
      ...entry,
      row: i + 2,
      phone: '1202555010' + i,
    }));
    const first = await h.prepare(entries);
    for (const row of entries.slice(0, 3))
      expect(await h.run(send(first, row))).toMatchObject({
        result: 'WEB_SENT',
      });
    h.worker.cancel();
    const worker = h.restart();
    const salt = 'fixture';
    const chatKey = await hash(salt + ':' + profileId + ':001@lid');
    const titleKey = await hash(salt + ':' + profileId + ':Saved name');
    h.local.values['assistant.hashSalt.v1'] = salt;
    await h.repository.update((s) => ({
      ...s,
      takeovers: {
        [chatKey]: { chatKey, titleKey, profileId, pausedAt: Date.now() },
      },
    }));
    const run = (command: unknown) =>
      worker.handle({ ...envelope(command), revision: 1 }, owner);
    const review = await run({ ...reviewed, entries });
    if (review.kind !== 'REVIEW') throw new Error('Missing review');
    expect(review.review.skipped.map((item) => item.row)).toEqual([2, 3, 4]);
    const { id } = review.review;
    expect(await run(start(id))).toEqual(ok);
    h.transport.identify.mockResolvedValueOnce({
      state: 'READY',
      identity: { title: 'Saved name', id: 'Saved name' },
      detail: 'CONTACT_INFO',
    });
    for (const row of entries.slice(3)) {
      expect(await run(send(id, row))).toEqual({
        kind: 'RESULT',
        result: row.row === 5 ? 'WEB_PAUSED' : 'WEB_SENT',
      });
    }
    expect(h.transport.stage.mock.calls.map((call) => call[2])).toEqual(
      entries.filter((item) => item.row !== 5).map((item) => item.phone),
    );
    expect(h.transport.commit).toHaveBeenCalledTimes(6);
    expect(await readWebDiagnostics(h.session, profileId)).toContainEqual({
      row: 5,
      code: 'WEB_PAUSED',
      detail: 'CONTACT_INFO',
    });
    expect(worker.running).toBe(false);
  });
  it('stops instead of skipping every contact when pause data cannot be checked', async () => {
    const h = harness();
    const chatKey = await hash('test-paused-chat');
    await h.repository.update((s) => ({
      ...s,
      takeovers: { [chatKey]: { chatKey, profileId, pausedAt: Date.now() } },
    }));
    const run = (command: unknown) =>
      h.worker.handle({ ...envelope(command), revision: 1 }, owner);
    const review = await run({ ...reviewed, entries: [entry, other] });
    if (review.kind !== 'REVIEW') throw new Error('Missing review');
    const { id } = review.review;
    expect(await run(start(id))).toEqual(ok);
    expect(await run(send(id))).toEqual({ kind: 'ERROR', code: 'STORAGE' });
    expect(await run(send(id, other))).toEqual(stopped);
    expect(h.transport.navigate).not.toHaveBeenCalled();
    expect(h.transport.stage).not.toHaveBeenCalled();
  });
  it('does not insert when settings change while resolving a contact', async () => {
    const h = harness();
    const id = await h.prepare();
    h.transport.identify.mockImplementationOnce(async () => {
      await h.repository.update((s) => ({ ...s, enabled: false }));
      return { state: 'READY', identity: { title: 'Contact', id: '123@lid' } };
    });
    expect(await h.run(send(id))).toEqual(stopped);
    expect(h.transport.stage).not.toHaveBeenCalled();
    expect(h.transport.commit).not.toHaveBeenCalled();
  });
  it('refuses to commit when staging reports a different identity', async () => {
    const h = harness();
    const id = await h.prepare();
    h.transport.stage.mockResolvedValueOnce({
      state: 'READY',
      identity: { title: 'Other contact', id: '123@lid' },
    });
    expect(await h.run(send(id))).toEqual({
      kind: 'ERROR',
      code: 'WEB_CHANGED',
    });
    expect(h.transport.commit).not.toHaveBeenCalled();
  });
  it('fails closed on an unavailable opt-out check for a paired business', async () => {
    const h = harness();
    h.local.values['replio.campaignPair.v1.' + profileId] = 'X'.repeat(43);
    const id = await h.prepare();
    h.backend.mockResolvedValueOnce({ kind: 'ERROR', code: 'OFFLINE' });
    expect(await h.run(send(id))).toMatchObject({ code: 'OFFLINE' });
    expect(h.backend.mock.calls[0]?.[2]).toEqual({ action: 'CHECK', entry });
    expect(h.transport.navigate).not.toHaveBeenCalled();
  });
  it('uses local opt-outs for both senders and keeps other recipients eligible', async () => {
    const h = harness();
    expect(
      await h.run({ action: 'SUPPRESS', phone: entry.phone, blocked: true }),
    ).toEqual(ok);
    expect(await h.run(reviewed)).toMatchObject({
      review: { skipped: [{ row: 2, reason: 'OPTED_OUT' }] },
    });
    h.local.values['replio.campaignPair.v1.' + profileId] = 'X'.repeat(43);
    const api = campaignRouter(
      h.repository,
      h.local,
      h.session,
      extensionId,
      h.backend,
    );
    h.backend.mockResolvedValueOnce({
      kind: 'REVIEW',
      review: {
        id: crypto.randomUUID(),
        expires: Date.now() + 60000,
        skipped: [],
      },
    });
    expect(
      await api(
        {
          ...envelope({
            action: 'REVIEW',
            catalogId: crypto.randomUUID(),
            entries: [entry, other],
          }),
          type: 'CAMPAIGN',
        },
        owner,
      ),
    ).toMatchObject({ review: { skipped: [{ row: 2, reason: 'OPTED_OUT' }] } });
    expect(h.backend.mock.calls[0]?.[2]).toMatchObject({ entries: [other] });
  });
});
