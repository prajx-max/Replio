import { describe, expect, it, vi } from 'vitest';
import { createHarness, extensionId, trustedSender } from './helpers.js';
import { WebCampaigns } from '../src/background/web-campaigns.js';
import type { WebTransport } from '../src/background/web-transport.js';
import { verificationMessage } from '../src/campaigns/verification-message.js';

vi.mock('../src/messaging/build.js', () => ({
  businessPreview: true,
  fixtureBuild: false,
}));

const entry = {
  row: 2,
  phone: '12025550101',
  content: { type: 'text', text: 'Reviewed message.' },
};
const owner = {
  ...trustedSender,
  documentId: 'review',
  tab: { id: 9 },
  url: 'chrome-extension://' + extensionId + '/options.html?campaigns',
};
const proof = {
  state: 'READY',
  detail: 'EDITOR_CONFIRMED',
  identity: { id: '123456789@lid', title: 'Office' },
} as const;

async function setup() {
  const { repository, local, session } = createHarness();
  const profileId = (await repository.load()).activeProfileId;
  const transport = {
    acquire: vi
      .fn<WebTransport['acquire']>()
      .mockResolvedValue({ tab: 7, documentKey: crypto.randomUUID() }),
    active: vi.fn<WebTransport['active']>().mockResolvedValue(true),
    navigate: vi.fn<WebTransport['navigate']>().mockResolvedValue('OK'),
    identify: vi.fn<WebTransport['identify']>().mockResolvedValue(proof),
    stage: vi.fn<WebTransport['stage']>().mockResolvedValue(proof),
    commit: vi.fn<WebTransport['commit']>().mockResolvedValue('SENT'),
    release: vi.fn<WebTransport['release']>(),
  };
  const worker = new WebCampaigns(
    repository,
    local,
    extensionId,
    transport,
    session,
  );
  const run = (command: unknown, sender = owner) =>
    worker.handle(
      {
        type: 'WEB_CAMPAIGN',
        version: 1,
        revision: 0,
        profileId,
        command,
      },
      sender,
    );
  const review = () => run({ action: 'WEB_REVIEW', entries: [entry] });
  const result = await review();
  if (result.kind !== 'REVIEW') throw new Error('Missing review');
  const id = result.review.id;
  const start = {
    action: 'START',
    id,
    consentConfirmed: true,
    windowConfirmed: false,
  };
  const test = { ...start, action: 'WEB_VERIFY', entry };
  return { run, review, start, test, transport, worker, session };
}

describe('Business preview contact verification', () => {
  it('checks a fresh number without a message, attempt claim or reusable send grant', async () => {
    const { run, review, test, transport, worker, session } = await setup();
    const response = await run(test);
    expect(response).toEqual({
      kind: 'VERIFICATION',
      response: { kind: 'OK' },
      detail: 'EDITOR_CONFIRMED',
    });
    expect(transport.identify).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(String),
      entry.phone,
    );
    expect(transport.stage).not.toHaveBeenCalled();
    expect(transport.commit).not.toHaveBeenCalled();
    expect(transport.release).toHaveBeenCalledOnce();
    expect(worker.running).toBe(false);
    expect(session.values).toEqual({});
    expect(await run({ ...test, action: 'SEND' })).toEqual({
      kind: 'ERROR',
      code: 'WEB_STOPPED',
    });
    expect(await review()).toMatchObject({
      kind: 'REVIEW',
      review: { skipped: [] },
    });
  });

  it('rejects untrusted owners, missing consent and changed numbers before navigation', async () => {
    const { run, test, transport } = await setup();
    expect(await run(test, { ...owner, documentId: 'other' })).toMatchObject({
      kind: 'ERROR',
    });
    expect(await run({ ...test, consentConfirmed: false })).toMatchObject({
      kind: 'ERROR',
    });
    expect(
      await run({ ...test, entry: { ...entry, phone: '12025550102' } }),
    ).toMatchObject({
      kind: 'VERIFICATION',
      response: { kind: 'ERROR' },
    });
    expect(transport.navigate).not.toHaveBeenCalled();
    expect(transport.stage).not.toHaveBeenCalled();
  });

  it('cannot interrupt an active batch or act as a second Start', async () => {
    const { run, start, test, transport } = await setup();
    expect(await run(start)).toEqual({ kind: 'OK' });
    expect(await run(test)).toEqual({ kind: 'ERROR', code: 'BUSY' });
    expect(transport.release).not.toHaveBeenCalled();
    expect(await run({ ...test, action: 'SEND' })).toEqual({
      kind: 'RESULT',
      result: 'WEB_SENT',
    });
    expect(transport.commit).toHaveBeenCalledOnce();
  });

  it('releases the tab once and rejects late proof after Stop', async () => {
    const { run, test, transport } = await setup();
    let finish!: (result: typeof proof) => void;
    transport.identify.mockReturnValueOnce(
      new Promise<typeof proof>((resolve) => {
        finish = resolve;
      }),
    );
    const operation = run(test);
    await vi.waitFor(() => expect(transport.identify).toHaveBeenCalledOnce());
    expect(await run({ action: 'WEB_END', id: test.id })).toEqual({
      kind: 'OK',
    });
    finish(proof);
    expect(await operation).toMatchObject({
      kind: 'VERIFICATION',
      response: { kind: 'ERROR' },
    });
    expect(transport.release).toHaveBeenCalledOnce();
    expect(transport.stage).not.toHaveBeenCalled();
    expect(transport.commit).not.toHaveBeenCalled();
  });

  it('returns the failed verification step without keeping the tab or claiming delivery', async () => {
    const { run, test, transport } = await setup();
    transport.identify.mockResolvedValueOnce({
      state: 'UNVERIFIED',
      detail: 'EDIT_UNAVAILABLE',
    });
    const response = await run(test);
    if (response.kind !== 'VERIFICATION') throw new Error('Missing check');
    expect(verificationMessage(response)).toContain('Edit button');
    expect(transport.release).toHaveBeenCalledOnce();
    expect(transport.stage).not.toHaveBeenCalled();
    expect(transport.commit).not.toHaveBeenCalled();
  });
});
