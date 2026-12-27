import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  CampaignAction,
  CampaignEntry,
  CampaignResponse,
} from '@assistant/contracts';
import { campaignRouter } from '../src/background/campaign-router.js';
import { defaultSettings } from '../src/background/mock-profile.js';
import { hash } from '../src/content/whatsapp/chat-metadata.js';
import {
  SETTINGS_KEY,
  SettingsRepository,
} from '../src/storage/settings-repository.js';
import { extensionId, MemoryArea, trustedSender } from './helpers.js';

const sender = {
  ...trustedSender,
  url: 'chrome-extension://' + extensionId + '/options.html?campaigns',
  tab: { id: 17 },
  documentId: 'fixture-campaign',
};
const profileId = defaultSettings().activeProfileId;
const token = 'X'.repeat(43);
const pair = { action: 'PAIR', token };
const catalog = {
  catalogId: crypto.randomUUID(),
  sender: '+1 202-555-0180',
  templates: [],
};
const id = crypto.randomUUID();
const entry: CampaignEntry = {
  row: 2,
  phone: '12025550123',
  content: { type: 'text', text: 'Your order is ready.' },
};
const review = {
  action: 'REVIEW',
  catalogId: catalog.catalogId,
  entries: [entry],
};
const start = {
  action: 'START',
  id,
  consentConfirmed: true,
  windowConfirmed: true,
};
const send = { ...start, action: 'SEND', entry };
const ok = { kind: 'OK' };
const stale = { kind: 'ERROR', code: 'STALE' };
const denied = { kind: 'ERROR', code: 'PROFILE' };
const unpaired = { kind: 'ERROR', code: 'PAIRING' };
const accepted = { kind: 'RESULT', result: 'ACCEPTED' };
const envelope = (command: unknown, revision = 0) => ({
  type: 'CAMPAIGN',
  version: 1,
  profileId,
  revision,
  command,
});

function harness(settings = defaultSettings()) {
  const local = new MemoryArea();
  local.values[SETTINGS_KEY] = structuredClone(settings);
  const session = new MemoryArea();
  const repository = new SettingsRepository(local);
  const call = vi.fn(
    async (
      owner: string,
      code: string,
      command: CampaignAction,
    ): Promise<CampaignResponse> => {
      if (owner !== profileId || code !== token)
        return { kind: 'ERROR', code: 'PAIRING' };
      switch (command.action) {
        case 'CATALOG':
          return { kind: 'CATALOG', catalog };
        case 'REVIEW':
          return {
            kind: 'REVIEW',
            review: { id, expires: Date.now() + 60000, skipped: [] },
          };
        case 'SUPPRESS':
          return { kind: 'OK' };
        case 'SEND':
          return { kind: 'RESULT', result: 'ACCEPTED' };
      }
    },
  );
  const restart = (storage = session) =>
    campaignRouter(
      new SettingsRepository(local),
      local,
      storage,
      extensionId,
      call,
    );
  const route = campaignRouter(repository, local, session, extensionId, call);
  const run = (command: unknown, revision = 0) =>
    route(envelope(command, revision), sender);
  async function prepare(row = entry) {
    expect(await run(pair)).toEqual({ kind: 'CATALOG', catalog });
    expect(await run({ ...review, entries: [row] })).toMatchObject({
      kind: 'REVIEW',
    });
    call.mockClear();
  }
  return { local, session, repository, call, restart, run, route, prepare };
}

afterEach(() => vi.useRealTimers());

describe('campaign worker trust and ownership', () => {
  it('only accepts a top-level campaign document in an extension tab', async () => {
    const h = harness();
    for (const source of [
      trustedSender,
      { ...sender, frameId: 1 },
      { ...sender, frameId: undefined },
      { ...sender, documentId: '' },
      { ...sender, tab: {} },
      { ...sender, id: 'different-extension' },
      { ...sender, url: trustedSender.url },
      { ...sender, url: 'https://web.whatsapp.com/' },
      { ...sender, url: sender.url.split('?')[0] },
      { ...sender, url: sender.url + '-copy' },
    ])
      expect(await h.route(envelope(pair), source)).toEqual(denied);
    expect(h.call).not.toHaveBeenCalled();
    expect(await h.run({ action: 'CATALOG' })).toEqual(unpaired);
  });

  it('does not retain invalid pairing codes, use an AI pairing, or forward untrusted fields', async () => {
    const settings = defaultSettings();
    settings.connections[profileId] = { token, autoSuggest: true };
    const h = harness(settings);
    expect(await h.run({ ...pair, token: 'short' })).toMatchObject({
      code: 'INVALID',
    });
    expect(
      await h.run({ ...pair, origin: 'https://other.example' }),
    ).toMatchObject({ code: 'INVALID' });
    expect(h.call).not.toHaveBeenCalled();
    expect(await h.run({ ...pair, token: 'Y'.repeat(43) })).toEqual(unpaired);
    expect(await h.run({ action: 'CATALOG' })).toEqual(unpaired);
    expect(h.call).toHaveBeenCalledTimes(1);
  });

  it('drops a pairing when the profile changes while checking the account', async () => {
    const h = harness();
    h.call.mockImplementationOnce(async () => {
      await h.repository.update((settings) => ({
        ...settings,
        enabled: false,
      }));
      return { kind: 'CATALOG', catalog };
    });
    expect(await h.run(pair)).toEqual(denied);
    expect(await h.run({ action: 'CATALOG' }, 1)).toEqual(unpaired);
  });

  it('keeps a pairing and review out of another active profile and rejects stale revisions', async () => {
    const h = harness();
    await h.prepare();
    expect(await h.run(start)).toEqual(ok);
    const other = 'other-business';
    await h.repository.update((settings) => ({
      ...settings,
      profiles: [...settings.profiles, { ...settings.profiles[0]!, id: other }],
      activeProfileId: other,
    }));
    expect(await h.run(send)).toEqual(denied);
    expect(await h.run(send, 1)).toEqual(denied);
    expect(
      await h.route({ ...envelope(send, 1), profileId: other }, sender),
    ).toEqual(unpaired);
    await h.repository.update((settings) => ({
      ...settings,
      activeProfileId: profileId,
    }));
    expect(await h.run(send, 2)).toEqual(stale);
    expect(h.call).not.toHaveBeenCalled();
  });

  it('does not issue a grant after settings change during review', async () => {
    const h = harness();
    await h.run(pair);
    h.call.mockImplementationOnce(async () => {
      await h.repository.update((s) => s);
      return {
        kind: 'REVIEW',
        review: { id, expires: Date.now() + 10000, skipped: [] },
      };
    });
    expect(await h.run(review)).toEqual(denied);
    expect(JSON.stringify(h.session.values)).not.toContain(id);
  });
});

describe('reviewed campaign dispatch', () => {
  it('binds one Start to the review, document, expiry and approved window', async () => {
    const h = harness();
    expect(await h.run(pair)).toMatchObject({ kind: 'CATALOG' });
    expect(await h.run(start)).toEqual(stale);
    await h.prepare();
    const other = { ...sender, documentId: 'reloaded-tab' };
    expect(await h.route(envelope(start), other)).toEqual(stale);
    expect(await h.run({ ...start, id: crypto.randomUUID() })).toEqual(stale);
    expect(await h.run({ ...start, consentConfirmed: false })).toMatchObject({
      code: 'INVALID',
    });
    expect(await h.run(send)).toEqual(stale);
    expect(await Promise.all([h.run(start), h.run(start)])).toEqual([
      ok,
      { kind: 'ERROR', code: 'BUSY' },
    ]);
    expect(await h.run(start)).toEqual(stale);
    expect(await h.route(envelope(send), other)).toEqual(stale);
    expect(await h.run({ ...send, windowConfirmed: false })).toEqual(stale);
    expect(await h.run({ ...send, consentConfirmed: false })).toMatchObject({
      code: 'INVALID',
    });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 60000);
    expect(await h.run(send)).toEqual(stale);
    expect(h.call).not.toHaveBeenCalled();
  });

  it('does not allow a later service-window confirmation to elevate an existing grant', async () => {
    const h = harness();
    await h.prepare();
    expect(await h.run({ ...start, windowConfirmed: false })).toEqual(ok);
    expect(await h.run({ ...send, windowConfirmed: false })).toEqual(stale);
    expect(await h.run(send)).toEqual(stale);
    expect(h.call).not.toHaveBeenCalled();
  });

  it('can forward an approved template without a service-window confirmation', async () => {
    const h = harness();
    const row: CampaignEntry = {
      ...entry,
      content: {
        type: 'template',
        template: {
          name: 'order_ready',
          language: 'en',
          body: 'Order {{1}} is ready.',
        },
        parameters: ['123'],
      },
    };
    await h.prepare(row);
    expect(await h.run({ ...start, windowConfirmed: false })).toEqual(ok);
    const command = { ...send, entry: row, windowConfirmed: false };
    expect(await h.run(command)).toEqual(accepted);
    expect(h.call).toHaveBeenCalledExactlyOnceWith(profileId, token, command);
  });

  it('restores the same document after worker suspension without persisting spreadsheet data or replaying sends', async () => {
    const h = harness();
    await h.prepare();
    expect(await h.run(start)).toEqual(ok);
    const restored = h.restart();
    expect(await restored(envelope(start), sender)).toEqual(stale);
    expect(await h.restart(new MemoryArea())(envelope(send), sender)).toEqual(
      stale,
    );
    expect(h.call).not.toHaveBeenCalled();
    expect(await restored(envelope(send), sender)).toEqual(accepted);
    expect(h.call).toHaveBeenCalledExactlyOnceWith(profileId, token, send);
    expect(JSON.stringify(h.session.values)).not.toContain(token);
    for (const area of [h.local, h.session])
      expect(JSON.stringify(area.values)).not.toMatch(
        /12025550123|Your order is ready/,
      );
  });

  it('invalidates a prior review after catalog reload and removes the campaign pairing on Forget', async () => {
    const h = harness();
    await h.prepare();
    await h.run(start);
    expect(await h.run({ action: 'CATALOG' })).toEqual({
      kind: 'CATALOG',
      catalog,
    });
    expect(await h.run(send)).toEqual(stale);
    expect(await h.run({ action: 'FORGET' })).toEqual(ok);
    expect(await h.restart()(envelope(review), sender)).toEqual(unpaired);
    expect(JSON.stringify(h.local.values)).not.toContain(token);
    expect(h.call).toHaveBeenCalledExactlyOnceWith(profileId, token, {
      action: 'CATALOG',
    });
  });

  it('rechecks settings after async grant lookup and before contacting the backend', async () => {
    const h = harness();
    await h.prepare();
    await h.run(start);
    vi.spyOn(h.session, 'get').mockImplementationOnce(async (key) => {
      await h.repository.update((settings) => ({
        ...settings,
        enabled: false,
      }));
      return { [key]: h.session.values[key] };
    });
    expect(await h.run(send)).toEqual(denied);
    expect(h.call).not.toHaveBeenCalled();
  });

  it('lets an operator block a recipient while disabled, without enabling sending', async () => {
    const h = harness({ ...defaultSettings(), enabled: false });
    await h.run(pair);
    h.call.mockClear();
    const suppress = { action: 'SUPPRESS', phone: entry.phone, blocked: true };
    expect(await h.run(suppress)).toEqual(ok);
    expect(await h.run(review)).toMatchObject({ code: 'DISABLED' });
    expect(await h.run(send)).toMatchObject({ code: 'DISABLED' });
    expect(h.call).toHaveBeenCalledExactlyOnceWith(profileId, token, suppress);
  });

  it('enforces actual business hours on Start and each send even if drafting is allowed after hours', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-05-04T11:59:00Z'));
    const settings = defaultSettings();
    const profile = settings.profiles[0]!;
    profile.timezone = 'UTC';
    profile.workingHours.outsideHoursAction = 'DRAFT';
    profile.workingHours.schedule = [
      { day: 1, opens: '12:00', closes: '12:01' },
    ];
    const h = harness(settings);
    await h.prepare();
    expect(await h.run(start)).toMatchObject({ code: 'HOURS' });
    vi.setSystemTime(new Date('2026-05-04T12:00:45Z'));
    await h.prepare();
    expect(await h.run(start)).toEqual(ok);
    vi.setSystemTime(new Date('2026-05-04T12:01:00Z'));
    expect(await h.run(send)).toMatchObject({ code: 'HOURS' });
    expect(h.call).not.toHaveBeenCalled();
  });

  it.each([
    'raw',
    'international',
    'c.us',
    's.whatsapp.net',
    'title',
    'missing salt',
  ])('honors takeover via %s', async (kind) => {
    const settings = defaultSettings();
    const salt = 'fixture-only-hash-salt';
    const aliases: Record<string, string> = {
      international: '+' + entry.phone,
      'c.us': entry.phone + '@c.us',
      's.whatsapp.net': entry.phone + '@s.whatsapp.net',
    };
    const phoneKey = await hash(
      salt + ':' + profileId + ':' + (aliases[kind] ?? entry.phone),
    );
    const chatKey = kind === 'title' ? 'a'.repeat(64) : phoneKey;
    settings.takeovers[chatKey] = {
      profileId,
      chatKey,
      pausedAt: Date.now(),
      ...(kind === 'title' ? { titleKey: phoneKey } : {}),
    };
    const h = harness(settings);
    if (kind !== 'missing salt') h.local.values['assistant.hashSalt.v1'] = salt;
    await h.prepare();
    await h.run(start);
    expect(await h.run(send)).toMatchObject({ code: 'TAKEOVER' });
    expect(h.call).not.toHaveBeenCalled();
  });
});
