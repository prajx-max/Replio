import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CampaignResponseSchema,
  type CampaignEntry,
} from '@assistant/contracts';
import { createBackend } from '../src/app.js';
import type { WhatsAppTransport } from '../src/providers/whatsapp.js';

const apps = new Set<ReturnType<typeof createBackend>>();
const databases: string[] = [];
afterEach(async () => {
  await Promise.all([...apps].map((app) => app.close()));
  apps.clear();
  for (const path of databases.splice(0)) {
    unlinkSync(path);
    rmdirSync(dirname(path));
  }
});
const template = {
  name: 'collection_ready',
  language: 'en',
  body: 'Hello {{1}}, your test order is ready.',
};
const first = {
  row: 2,
  phone: '12025550101',
  content: { type: 'template', template, parameters: ['Fictional customer'] },
} satisfies CampaignEntry;
const second = {
  row: 4,
  phone: '12025550102',
  content: {
    type: 'text',
    text: 'Here is your requested fictional update.\nThank you!',
  },
} satisfies CampaignEntry;
const stale = { kind: 'ERROR', code: 'STALE' };
const accepted = { kind: 'RESULT', result: 'ACCEPTED' };
const catalogCommand = { action: 'CATALOG' };
const dispatch = (
  id: string,
  entry: CampaignEntry,
  windowConfirmed = false,
) => ({
  action: 'SEND',
  id,
  entry,
  consentConfirmed: true,
  windowConfirmed,
});
const extension = 'chrome-extension://' + 'f'.repeat(32);

async function start(campaignDatabase = ':memory:') {
  const catalog = vi
    .fn<WhatsAppTransport['catalog']>()
    .mockResolvedValue({ sender: '+1 202 555 0118', templates: [template] });
  const send = vi.fn<WhatsAppTransport['send']>().mockResolvedValue('ACCEPTED');
  const app = createBackend({
    port: 0,
    whatsapp: { catalog, send },
    campaignDatabase,
    campaignRetentionDays: 2,
  });
  apps.add(app);
  const origin = await app.listen();
  const base = origin + '/setup/campaigns';
  const profileId = 'shop';
  const page = await fetch(base + '?profileId=' + profileId);
  expect(page.status).toBe(200);
  const cookie = page.headers.get('set-cookie')?.split(';')[0] ?? '';
  const stateUrl = base + '/state?profileId=' + profileId;
  const { csrf } = (await (
    await fetch(stateUrl, { headers: { cookie } })
  ).json()) as { csrf: string };
  const setup = (
    action: string,
    input: unknown,
    headers: Record<string, string> = {},
  ) =>
    fetch(base + '/' + action, {
      method: 'POST',
      headers: {
        cookie,
        Origin: origin,
        'x-csrf-token': csrf,
        'content-type': 'application/json',
        ...headers,
      },
      body: JSON.stringify(input),
    });
  const settings = {
    profileId,
    phoneNumberId: '12345678',
    wabaId: '87654321',
    accessToken: randomBytes(24).toString('base64url'),
    remember: false,
  };
  async function pair(other = profileId) {
    const response = await setup('configure', {
      ...settings,
      profileId: other,
    });
    expect(response.status).toBe(200);
    const state = (await response.json()) as { pairingCode: string };
    expect(JSON.stringify(state)).not.toContain(settings.accessToken);
    return state.pairingCode;
  }
  function request(
    token: string,
    command: unknown,
    business = profileId,
    requestOrigin = extension,
  ) {
    return fetch(origin + '/api/campaigns', {
      method: 'POST',
      headers: {
        Origin: requestOrigin,
        'x-assistant-token': token,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ profileId: business, command }),
    });
  }
  async function session(business = profileId) {
    const token = await pair(business);
    const run = async (command: unknown) => {
      const response = await request(token, command, business);
      const result = CampaignResponseSchema.parse(await response.json());
      expect(response.ok).toBe(result.kind !== 'ERROR');
      return result;
    };
    const connected = await run(catalogCommand);
    if (connected.kind !== 'CATALOG')
      throw new Error('Expected approved templates');
    const reviewCommand = (entries: CampaignEntry[]) => ({
      action: 'REVIEW',
      catalogId: connected.catalog.catalogId,
      entries,
    });
    const review = async (entries: CampaignEntry[] = [first, second]) => {
      const response = await run(reviewCommand(entries));
      if (response.kind !== 'REVIEW') throw new Error('Review failed');
      return response.review;
    };
    return { run, review, reviewCommand };
  }
  return {
    origin,
    cookie,
    page,
    stateUrl,
    setup,
    settings,
    request,
    pair,
    session,
    catalog,
    send,
    async stop() {
      await app.close();
      apps.delete(app);
    },
  };
}

describe('Local campaign authorization and review', () => {
  it('checks a paired Web recipient locally without loading templates or authorizing a send', async () => {
    const h = await start();
    const token = await h.pair();
    const check = { action: 'CHECK', entry: second };
    expect(await (await h.request(token, check, 'other')).json()).toEqual({
      kind: 'ERROR',
      code: 'PAIRING',
    });
    expect(await (await h.request(token, check)).json()).toEqual({
      kind: 'OK',
    });
    expect(
      await (
        await h.request(token, dispatch(randomUUID(), second, true))
      ).json(),
    ).toEqual(stale);
    await h.request(token, {
      action: 'SUPPRESS',
      phone: second.phone,
      blocked: true,
    });
    expect(await (await h.request(token, check)).json()).toEqual({
      kind: 'RESULT',
      result: 'OPTED_OUT',
    });
    expect(h.catalog).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
  });
  it('shares prior API attempt protection with a paired Web campaign', async () => {
    const h = await start();
    const { run, review } = await h.session();
    const grant = await review([second]);
    expect(await run(dispatch(grant.id, second, true))).toEqual(accepted);
    expect(await run({ action: 'CHECK', entry: second })).toEqual({
      kind: 'RESULT',
      result: 'PREVIOUS_ATTEMPT',
    });
    expect(h.send).toHaveBeenCalledTimes(1);
  });
  it('keeps sender and model setup sessions separate when both tabs are open', async () => {
    const h = await start();
    const model = await fetch(h.origin + '/setup');
    const modelCookie = model.headers.get('set-cookie')?.split(';')[0] ?? '';
    const cookie = modelCookie + '; ' + h.cookie;
    const modelUrl = h.origin + '/setup/state?profileId=shop';
    expect((await fetch(modelUrl, { headers: { cookie } })).ok).toBe(true);
    expect((await fetch(h.stateUrl, { headers: { cookie } })).ok).toBe(true);
    expect(
      (await fetch(modelUrl, { headers: { cookie: h.cookie } })).status,
    ).toBe(403);
    expect(
      (await fetch(h.stateUrl, { headers: { cookie: modelCookie } })).status,
    ).toBe(403);
  });
  it('requires the local setup session and CSRF token and keeps Meta credentials off the wire to the extension', async () => {
    const h = await start();
    expect(await h.page.text()).toContain('Campaign pairing code');
    expect((await fetch(h.stateUrl)).status).toBe(403);
    expect(
      (
        await fetch(h.stateUrl, {
          headers: { cookie: h.cookie, Origin: extension },
        })
      ).status,
    ).toBe(403);
    for (const headers of [
      { cookie: '' },
      { 'x-csrf-token': '' },
      { Origin: extension },
    ]) {
      expect((await h.setup('configure', h.settings, headers)).status).toBe(
        403,
      );
    }
    expect(
      (await h.setup('configure', { ...h.settings, wabaId: '../accounts' }))
        .status,
    ).toBe(400);
    const token = await h.pair();
    const state = await fetch(h.stateUrl, { headers: { cookie: h.cookie } });
    const stateText = await state.text();
    expect(stateText).toContain(token);
    expect(stateText).not.toContain(h.settings.accessToken);
    expect((await h.request('', catalogCommand)).status).toBe(403);
    expect(
      (await h.request(token, catalogCommand, 'shop', 'https://example.org'))
        .status,
    ).toBe(403);
    expect((await h.request(token, catalogCommand, 'other')).ok).toBe(false);
    expect(h.catalog).not.toHaveBeenCalled();
    const catalog = await h.request(token, catalogCommand);
    expect(catalog.headers.get('access-control-allow-origin')).toBe(extension);
    const body = await catalog.text();
    expect(body).not.toContain(h.settings.accessToken);
    expect(body).not.toContain(token);
    expect(h.catalog).toHaveBeenCalledExactlyOnceWith({
      profileId: 'shop',
      accessToken: h.settings.accessToken,
      phoneNumberId: h.settings.phoneNumberId,
      wabaId: h.settings.wabaId,
    });
    expect(
      (
        await fetch(h.origin + '/api/status', {
          headers: { 'x-assistant-token': token },
        })
      ).status,
    ).toBe(403);
    expect(h.send).not.toHaveBeenCalled();
  });
  it('requires an exact approved template, unique rows and recipients, and a fresh review', async () => {
    const h = await start();
    const { run, review, reviewCommand } = await h.session();
    const edited = {
      ...first,
      content: {
        ...first.content,
        template: { ...template, body: 'Forged {{1}}' },
      },
    };
    for (const entries of [
      [edited],
      [first, { ...second, row: first.row }],
      [first, { ...second, phone: first.phone }],
      [
        {
          ...second,
          content: { ...second.content, text: h.settings.accessToken },
        },
      ],
    ])
      expect(await run(reviewCommand(entries))).toEqual({
        kind: 'ERROR',
        code: 'INVALID',
      });
    expect(
      await run({ ...reviewCommand([first]), catalogId: randomUUID() }),
    ).toEqual(stale);
    const before = await review();
    const current = await review();
    expect(await run(dispatch(before.id, first))).toEqual(stale);
    await run(catalogCommand);
    expect(await run(dispatch(current.id, first))).toEqual(stale);
    expect(h.send).not.toHaveBeenCalled();
  });
  it('discards templates if the business revokes its code during the lookup', async () => {
    const h = await start();
    const token = await h.pair();
    h.catalog.mockImplementationOnce(async () => {
      await h.setup('clear', { profileId: 'shop' });
      return { sender: '+1 202 555 0118', templates: [template] };
    });
    const response = await h.request(token, catalogCommand);
    expect(await response.json()).toEqual(stale);
    expect(h.send).not.toHaveBeenCalled();
  });
  it('binds each dispatch to reviewed details in order, explicit permission and service window confirmation for text', async () => {
    const h = await start();
    const { run, review } = await h.session();
    const { id, skipped } = await review();
    expect(skipped).toEqual([]);
    expect(
      await run({ ...dispatch(id, first), consentConfirmed: false }),
    ).toEqual({ kind: 'ERROR', code: 'INVALID' });
    for (const entry of [
      second,
      { ...first, phone: second.phone },
      { ...first, row: 10 },
      { ...first, content: { ...first.content, parameters: ['Other person'] } },
    ])
      expect(await run(dispatch(id, entry, true))).toEqual(stale);
    expect(h.send).not.toHaveBeenCalled();
    expect(await run(dispatch(id, first))).toEqual(accepted);
    expect(await run(dispatch(id, first))).toEqual(stale);
    expect(await run(dispatch(id, second))).toEqual(stale);
    expect(await run(dispatch(id, second, true))).toEqual(accepted);
    expect(
      h.send.mock.calls.map(([, phone, content]) => ({ phone, content })),
    ).toEqual([
      { phone: first.phone, content: first.content },
      { phone: second.phone, content: second.content },
    ]);
    expect((await review()).skipped).toEqual(
      [2, 4].map((row) => ({ row, reason: 'PREVIOUS_ATTEMPT' })),
    );
  });
  it('revokes previously reviewed work after removal, token rotation or review expiry', async () => {
    const h = await start();
    const one = await h.session();
    const { id } = await one.review();
    await h.setup('configure', {
      ...h.settings,
      accessToken: randomBytes(24).toString('base64url'),
    });
    expect(await one.run(dispatch(id, first))).toEqual({
      kind: 'ERROR',
      code: 'PAIRING',
    });
    const two = await h.session();
    const next = await two.review();
    expect(await two.run(dispatch(id, first))).toEqual(stale);
    expect((await h.setup('clear', { profileId: 'shop' })).ok).toBe(true);
    expect(await two.run(dispatch(next.id, first))).toEqual({
      kind: 'ERROR',
      code: 'PAIRING',
    });
    const three = await h.session();
    const expires = await three.review();
    vi.spyOn(Date, 'now').mockReturnValue(expires.expires + 1);
    expect(await three.run(dispatch(expires.id, first))).toEqual(stale);
    expect(h.send).not.toHaveBeenCalled();
  });
  it('rechecks opt-outs between review and send and isolates suppression by business', async () => {
    const h = await start();
    const shop = await h.session();
    const other = await h.session('other');
    const suppress = { action: 'SUPPRESS', phone: first.phone, blocked: true };
    const pending = await shop.review();
    expect(await shop.run(suppress)).toEqual({ kind: 'OK' });
    expect(await shop.run(dispatch(pending.id, first))).toEqual({
      kind: 'RESULT',
      result: 'OPTED_OUT',
    });
    expect((await shop.review()).skipped).toEqual([
      { row: 2, reason: 'OPTED_OUT' },
    ]);
    const allowed = await other.review();
    expect(allowed.skipped).toEqual([]);
    expect(await other.run(dispatch(allowed.id, first))).toEqual(accepted);
    expect(await shop.run({ ...suppress, blocked: false })).toEqual({
      kind: 'OK',
    });
    expect((await shop.review()).skipped).toEqual([]);
    expect(h.send).toHaveBeenCalledOnce();
    expect(h.send.mock.calls[0]?.[0].profileId).toBe('other');
  });
  it('serializes concurrent requests and allows opting out while a send is in flight', async () => {
    const h = await start();
    const { run, review } = await h.session();
    const { id } = await review();
    let finish!: () => void;
    h.send.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve('ACCEPTED');
        }),
    );
    const sending = run(dispatch(id, first));
    try {
      await vi.waitFor(() => expect(h.send).toHaveBeenCalledOnce());
      for (const entry of [first, second])
        expect(await run(dispatch(id, entry, true))).toEqual({
          kind: 'ERROR',
          code: 'BUSY',
        });
      expect(
        await run({ action: 'SUPPRESS', phone: second.phone, blocked: true }),
      ).toEqual({ kind: 'OK' });
    } finally {
      finish();
    }
    expect(await sending).toEqual(accepted);
    expect(await run(dispatch(id, second, true))).toEqual({
      kind: 'RESULT',
      result: 'OPTED_OUT',
    });
    expect(h.send).toHaveBeenCalledOnce();
  });
  it.each(['AUTH_ERROR', 'RATE_LIMITED', 'TEMPLATE_ERROR'] as const)(
    'stops after a definitive %s error until another review',
    async (result) => {
      const h = await start();
      const { run, review } = await h.session();
      const { id } = await review();
      h.send.mockResolvedValueOnce(result);
      expect(await run(dispatch(id, first))).toEqual({
        kind: 'RESULT',
        result,
      });
      expect(await run(dispatch(id, second, true))).toEqual(stale);
      expect((await review()).skipped).toEqual([]);
      expect(h.send).toHaveBeenCalledOnce();
    },
  );
  it('retains accepted, unconfirmed and opted-out recipients on restart without storing raw customer data', async () => {
    const db = join(
      mkdtempSync(join(tmpdir(), 'replio-campaigns-')),
      'test.db',
    );
    databases.push(db);
    const h = await start(db);
    const { run, review } = await h.session();
    const third = { ...first, phone: '12025550103', row: 6 };
    await run({ action: 'SUPPRESS', phone: third.phone, blocked: true });
    const { id } = await review();
    expect(await run(dispatch(id, first))).toEqual(accepted);
    h.send.mockRejectedValueOnce(new Error('Network failure'));
    expect(await run(dispatch(id, second, true))).toEqual({
      kind: 'RESULT',
      result: 'UNKNOWN',
    });
    await h.stop();
    const bytes = readFileSync(db);
    for (const value of [
      first.phone,
      second.phone,
      third.phone,
      second.content.text,
      first.content.parameters[0]!,
      template.body,
      h.settings.accessToken,
    ])
      expect(bytes.includes(Buffer.from(value))).toBe(false);
    const next = await start(db);
    const restored = await next.session();
    expect(await restored.run(dispatch(id, second, true))).toEqual(stale);
    expect((await restored.review([first, second, third])).skipped).toEqual([
      { row: 2, reason: 'PREVIOUS_ATTEMPT' },
      { row: 4, reason: 'PREVIOUS_ATTEMPT' },
      { row: 6, reason: 'OPTED_OUT' },
    ]);
    await next.stop();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3 * 86400000);
    const expired = await start(db);
    const refreshed = await expired.session();
    expect((await refreshed.review([first, second, third])).skipped).toEqual([
      { row: 6, reason: 'OPTED_OUT' },
    ]);
    expect(next.send).not.toHaveBeenCalled();
    expect(expired.send).not.toHaveBeenCalled();
  });
});
