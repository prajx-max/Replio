import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CampaignCredentials } from '../src/services/campaign-credentials.js';
import { ConfigurationStore } from '../src/services/configuration.js';

const stores: (CampaignCredentials | ConfigurationStore)[] = [];
const files: string[] = [];
function file() {
  const path = join(
    mkdtempSync(join(tmpdir(), 'replio-campaign-')),
    '.env.whatsapp',
  );
  files.push(path);
  return path;
}
function open(path?: string) {
  const store = new CampaignCredentials(path);
  stores.push(store);
  return store;
}
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const path of files.splice(0)) {
    if (existsSync(path)) unlinkSync(path);
    rmdirSync(dirname(path));
  }
});
const synthetic = () => randomBytes(24).toString('base64url');
const sender = {
  profileId: 'shop',
  phoneNumberId: '12345678',
  wabaId: '87654321',
};

describe('Campaign sender setup', () => {
  it('keeps WhatsApp and AI capabilities separate, scoped and revocable', () => {
    const store = open();
    const ai = new ConfigurationStore();
    stores.push(ai);
    const aiPair = ai.configure({
      profileId: sender.profileId,
      apiKey: synthetic(),
      provider: 'openai',
      model: 'test',
    }).pairingCode;
    const accessToken = synthetic();
    const state = store.configure({ ...sender, accessToken });
    expect(state).toEqual({
      configured: true,
      phoneNumberId: sender.phoneNumberId,
      wabaId: sender.wabaId,
      pairingCode: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      remembered: false,
      persistenceAvailable: false,
    });
    expect(JSON.stringify(state)).not.toContain(accessToken);
    expect(store.describe(sender.profileId)).toEqual(state);
    expect(store.authorize(state.pairingCode)).toEqual({
      ...sender,
      accessToken,
    });
    expect(store.authorize(accessToken)).toBeNull();
    expect(store.authorize(aiPair)).toBeNull();
    expect(ai.authorize(state.pairingCode)).toBeNull();
    const other = store.configure({
      ...sender,
      profileId: 'other',
      accessToken: synthetic(),
    });
    expect(store.authorize(other.pairingCode)?.profileId).toBe('other');
    store.clear('shop');
    expect(store.authorize(state.pairingCode)).toBeNull();
    expect(store.describe('shop').pairingCode).toBe('');
    expect(store.describe('other')).toEqual(other);
    expect(ai.authorize(aiPair)?.profileId).toBe('shop');
    store.close();
    expect(store.authorize(other.pairingCode)).toBeNull();
  });
  it('rotates capabilities when the sender or token changes and never transfers a token to a different sender', () => {
    const store = open();
    const before = store.configure({ ...sender, accessToken: synthetic() });
    const afterToken = synthetic();
    expect(store.configure({ ...sender, accessToken: '' })).toEqual(before);
    for (const change of [
      { phoneNumberId: '567890' },
      { wabaId: '987654' },
      { profileId: 'other' },
    ])
      expect(() => store.configure({ ...sender, ...change })).toThrow(
        'NOT_CONFIGURED',
      );
    expect(store.describe('shop')).toEqual(before);
    const current = store.configure({ ...sender, accessToken: afterToken });
    expect(store.authorize(before.pairingCode)).toBeNull();
    const updated = {
      ...sender,
      phoneNumberId: '567890',
      accessToken: afterToken,
    };
    const changed = store.configure(updated);
    expect(store.authorize(current.pairingCode)).toBeNull();
    expect(store.authorize(changed.pairingCode)).toEqual(updated);
  });
  it.each([
    { profileId: ' ' },
    { phoneNumberId: '../messages' },
    { wabaId: '1?x' },
    { accessToken: 'bad\r\nheader' },
    { accessToken: 'x'.repeat(4097) },
    { apiUrl: 'https://example.org' },
    { remember: 'yes' },
  ])('rejects malformed configuration and extra fields', (change) => {
    const store = open();
    expect(() =>
      store.configure({ ...sender, accessToken: synthetic(), ...change }),
    ).toThrow('INVALID_REQUEST');
    expect(store.describe('shop').configured).toBe(false);
  });
  it('restores only remembered connections and durably revokes them', () => {
    const path = file();
    const store = open(path);
    const input = { ...sender, accessToken: synthetic() };
    const initial = store.configure(input);
    expect(existsSync(path)).toBe(false);
    const saved = store.configure({ ...sender, remember: true });
    expect(saved.pairingCode).toBe(initial.pairingCode);
    const session = store.configure({
      ...sender,
      profileId: 'temporary',
      accessToken: synthetic(),
    });
    if (process.platform !== 'win32')
      expect(statSync(path).mode & 0o777).toBe(0o600);
    store.close();
    const next = open(path);
    expect(next.authorize(saved.pairingCode)).toEqual(input);
    expect(next.describe('shop')).toEqual(saved);
    expect(next.authorize(session.pairingCode)).toBeNull();
    next.clear('shop');
    next.close();
    expect(open(path).authorize(saved.pairingCode)).toBeNull();
  }, 15000);
  it('removes a remembered token from disk when switching to session-only', () => {
    const path = file();
    const store = open(path);
    const { pairingCode } = store.configure({
      ...sender,
      accessToken: synthetic(),
      remember: true,
    });
    store.configure({ ...sender, remember: false });
    expect(store.authorize(pairingCode)?.profileId).toBe('shop');
    store.close();
    expect(open(path).authorize(pairingCode)).toBeNull();
  }, 15000);
  it('keeps existing credentials active after a failed save or revocation', () => {
    const path = file();
    const store = open(path);
    const input = { ...sender, accessToken: synthetic() };
    const saved = store.configure({ ...input, remember: true });
    const damaged = 'unknown=' + synthetic();
    writeFileSync(path, damaged);
    expect(() =>
      store.configure({ ...sender, accessToken: synthetic(), remember: false }),
    ).toThrow('CONFIGURATION_SAVE_FAILED');
    expect(() => store.clear('shop')).toThrow('CONFIGURATION_SAVE_FAILED');
    expect(store.describe('shop')).toEqual(saved);
    expect(store.authorize(saved.pairingCode)).toEqual(input);
    expect(readFileSync(path, 'utf8')).toBe(damaged);
    expect(() => open(path)).toThrow(/\.env\.whatsapp/);
  }, 15000);
  it.each([
    { profileId: 'another' },
    { pairingCode: randomBytes(32).toString('base64url') },
  ])('refuses duplicate pairing or owner records', (change) => {
    const path = file();
    const first = {
      ...sender,
      accessToken: synthetic(),
      pairingCode: randomBytes(32).toString('base64url'),
    };
    const encoded = Buffer.from(
      JSON.stringify([first, { ...first, ...change }]),
    ).toString('base64url');
    writeFileSync(path, 'REPLIO_WHATSAPP_CREDENTIALS_V1=' + encoded);
    expect(() => open(path)).toThrow(/\.env\.whatsapp/);
  });
});
