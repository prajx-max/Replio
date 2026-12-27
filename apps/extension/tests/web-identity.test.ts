import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryArea } from './helpers.js';
import { WebIdentityMemory } from '../src/background/web-identity.js';
import { opaquePeerHash, phoneHash } from '../src/messaging/web-identity.js';

const business = 'fixture-business';
const key = 'replio.webIdentity.v1.' + business;
const tab = 14;
const firstPhone = '12025550101';
const secondPhone = '12025550102';
const thirdPhone = '12025550103';
const firstPeer = '74000192843@lid';
const secondPeer = '74000192844@lid';
const retentionMs = 24 * 60 * 60 * 1000;

afterEach(() => vi.useRealTimers());

describe('verified Web contact memory', () => {
  it('stores nothing before learning and saves only scoped fingerprints', async () => {
    const session = new MemoryArea();
    const memory = WebIdentityMemory.open(session, business, tab);
    expect(await memory.hint(firstPhone)).toBeUndefined();
    expect(session.values).toEqual({});

    await memory.learn(firstPhone, firstPeer);
    const hint = await memory.hint(firstPhone);
    expect(hint).toBeDefined();
    expect(hint!.peerHash).toBe(await opaquePeerHash(hint!.salt, firstPeer));
    expect(JSON.stringify(session.values)).not.toContain(firstPhone);
    expect(JSON.stringify(session.values)).not.toContain(firstPeer);
    expect(
      await WebIdentityMemory.open(session, business, tab).hint(firstPhone),
    ).toEqual(hint);
    expect(await memory.hint(secondPhone)).toBeUndefined();
    expect(
      await WebIdentityMemory.open(new MemoryArea(), business, tab).hint(
        firstPhone,
      ),
    ).toBeUndefined();
  });

  it('isolates business records and discards old tab mappings', async () => {
    const session = new MemoryArea();
    const memory = WebIdentityMemory.open(session, business, tab);
    await memory.learn(firstPhone, firstPeer);
    const hint = await memory.hint(firstPhone);
    const otherBusiness = WebIdentityMemory.open(session, 'another', tab);
    expect(await otherBusiness.hint(firstPhone)).toBeUndefined();
    await otherBusiness.learn(firstPhone, firstPeer);
    expect(await otherBusiness.hint(firstPhone)).not.toEqual(hint);
    const otherTab = WebIdentityMemory.open(session, business, tab + 1);
    expect(await otherTab.hint(firstPhone)).toBeUndefined();
    expect(await memory.hint(firstPhone)).toBeUndefined();
    expect(await otherBusiness.hint(firstPhone)).toBeDefined();
  });

  it('checks expiry on every lookup and never extends it on a hit', async () => {
    vi.useFakeTimers();
    const session = new MemoryArea();
    const memory = WebIdentityMemory.open(session, business, tab);
    await memory.learn(firstPhone, firstPeer);
    const before = structuredClone(session.values);
    vi.advanceTimersByTime(retentionMs - 1);
    expect(await memory.hint(firstPhone)).toBeDefined();
    expect(before).toEqual(session.values);
    vi.advanceTimersByTime(1);
    expect(await memory.hint(firstPhone)).toBeUndefined();
    expect(session.values[key]).toMatchObject({ identities: {} });
  });

  it('only refreshes a valid mapping when the caller provides fresh proof', async () => {
    vi.useFakeTimers();
    const session = new MemoryArea();
    const memory = WebIdentityMemory.open(session, business, tab);
    await memory.learn(firstPhone, firstPeer);
    vi.advanceTimersByTime(retentionMs - 1);
    await memory.learn(firstPhone, firstPeer);
    vi.advanceTimersByTime(1);
    expect(await memory.hint(firstPhone)).toBeDefined();
  });

  it('never creates or refreshes a positive identity on observation alone', async () => {
    vi.useFakeTimers();
    const session = new MemoryArea();
    const memory = WebIdentityMemory.open(session, business, tab);
    const write = vi.spyOn(session, 'set');
    await memory.observe(firstPhone, firstPeer);
    expect(write).not.toHaveBeenCalled();
    expect(await memory.hint(firstPhone)).toBeUndefined();
    await memory.learn(firstPhone, firstPeer);
    const state = structuredClone(session.values);
    write.mockClear();
    vi.advanceTimersByTime(retentionMs - 1);
    await memory.observe(firstPhone, firstPeer);
    await memory.observe(secondPhone, secondPeer);
    expect(write).not.toHaveBeenCalled();
    expect(session.values).toEqual(state);
    vi.advanceTimersByTime(1);
    expect(await memory.hint(firstPhone)).toBeUndefined();
  });

  it('invalidates changed peers during direct observation even when no send follows', async () => {
    const session = new MemoryArea();
    const memory = WebIdentityMemory.open(session, business, tab);
    await memory.learn(firstPhone, firstPeer);
    await memory.observe(firstPhone, secondPeer);
    expect(await memory.hint(firstPhone)).toBeUndefined();
    await memory.learn(secondPhone, firstPeer);
    expect(await memory.hint(secondPhone)).toBeUndefined();
    // The replacement becomes a hint only when a directly verified send
    // is confirmed later.
    await memory.learn(firstPhone, secondPeer);
    expect(await memory.hint(firstPhone)).toBeDefined();
    await memory.observe(thirdPhone, secondPeer);
    expect(await memory.hint(firstPhone)).toBeUndefined();
    expect(await memory.hint(thirdPhone)).toBeUndefined();
    await memory.learn(thirdPhone, secondPeer);
    expect(await memory.hint(thirdPhone)).toBeUndefined();
  });

  it('quarantines an opaque peer proven against conflicting phone numbers', async () => {
    vi.useFakeTimers();
    const session = new MemoryArea();
    const original = WebIdentityMemory.open(session, business, tab);
    const recreated = WebIdentityMemory.open(session, business, tab);
    await original.learn(firstPhone, firstPeer);
    expect(await recreated.hint(firstPhone)).toBeDefined();
    await recreated.learn(secondPhone, firstPeer);
    expect(await original.hint(firstPhone)).toBeUndefined();
    expect(await recreated.hint(secondPhone)).toBeUndefined();
    await original.learn(firstPhone, firstPeer);
    expect(await original.hint(firstPhone)).toBeUndefined();
    vi.advanceTimersByTime(retentionMs);
    await original.learn(firstPhone, firstPeer);
    expect(await original.hint(firstPhone)).toBeDefined();
  });

  it('retires the former peer when fresh proof finds a different peer for the same phone', async () => {
    const session = new MemoryArea();
    const memory = WebIdentityMemory.open(session, business, tab);
    await memory.learn(firstPhone, firstPeer);
    const first = await memory.hint(firstPhone);
    await memory.learn(firstPhone, secondPeer);
    const second = await memory.hint(firstPhone);
    expect(second).toBeDefined();
    expect(second!.peerHash).toBe(
      await opaquePeerHash(second!.salt, secondPeer),
    );
    expect(second).not.toEqual(first);
    await memory.learn(secondPhone, firstPeer);
    expect(await memory.hint(secondPhone)).toBeUndefined();
    expect(await memory.hint(firstPhone)).toEqual(second);
  });

  it('rejects names, unbound phone IDs and malformed cached data as proof', async () => {
    const session = new MemoryArea();
    const memory = WebIdentityMemory.open(session, business, tab);
    await memory.learn(firstPhone, 'Saved contact');
    await memory.learn(firstPhone, firstPhone + '@c.us');
    await memory.learn('abc', firstPeer);
    expect(session.values).toEqual({});
    expect(await memory.hint(firstPhone)).toBeUndefined();
    session.values[key] = { tab, salt: 'bad', identities: { secret: 'value' } };
    expect(await memory.hint(firstPhone)).toBeUndefined();
    await memory.learn(firstPhone, firstPeer);
    expect(await memory.hint(firstPhone)).toBeDefined();
  });

  it('discards a stored record with contradictory fingerprints', async () => {
    const session = new MemoryArea();
    const memory = WebIdentityMemory.open(session, business, tab);
    const salt = crypto.randomUUID();
    const peerHash = await opaquePeerHash(salt, firstPeer);
    const expires = Date.now() + 1000;
    session.values[key] = {
      tab,
      salt,
      identities: {
        [await phoneHash(salt, firstPhone)]: { peerHash, expires },
        [await phoneHash(salt, secondPhone)]: { peerHash, expires },
      },
      conflicts: {},
    };
    expect(await memory.hint(firstPhone)).toBeUndefined();
    expect(await memory.hint(secondPhone)).toBeUndefined();
    expect(session.values[key]).toMatchObject({ identities: {} });
  });

  it('bounds cached pairs and discards the earliest expiry first', async () => {
    const session = new MemoryArea();
    const salt = crypto.randomUUID();
    const now = Date.now();
    const oldest = await phoneHash(salt, firstPhone);
    session.values[key] = {
      tab,
      salt,
      identities: {
        [oldest]: {
          peerHash: await opaquePeerHash(salt, firstPeer),
          expires: now + 1_000,
        },
        ...Object.fromEntries(
          Array.from({ length: 511 }, (_, index) => [
            (index + 1).toString(16).padStart(64, '0'),
            {
              peerHash: (index + 1001).toString(16).padStart(64, '0'),
              expires: now + 2_000 + index,
            },
          ]),
        ),
      },
      conflicts: {},
    };
    const memory = WebIdentityMemory.open(session, business, tab);
    expect(await memory.hint(firstPhone)).toBeDefined();
    await memory.learn(thirdPhone, secondPeer);
    expect(await memory.hint(firstPhone)).toBeUndefined();
    expect(await memory.hint(thirdPhone)).toBeDefined();
    const record = session.values[key] as {
      identities: Record<string, unknown>;
    };
    expect(Object.keys(record.identities)).toHaveLength(512);
  });

  it('does not provide hints on storage errors and propagates failed learning', async () => {
    const session = new MemoryArea();
    const memory = WebIdentityMemory.open(session, business, tab);
    await memory.learn(firstPhone, firstPeer);
    vi.spyOn(session, 'get').mockRejectedValueOnce(new Error('Read refused'));
    expect(await memory.hint(firstPhone)).toBeUndefined();
    vi.spyOn(session, 'set').mockRejectedValueOnce(new Error('Write refused'));
    await expect(memory.learn(secondPhone, firstPeer)).rejects.toThrow(
      'Write refused',
    );
    expect(await memory.hint(firstPhone)).toBeUndefined();
    expect(
      await WebIdentityMemory.open(session, business, tab).hint(firstPhone),
    ).toBeUndefined();
    expect(session.values[key]).toMatchObject({ identities: {} });
  });

  it('fails closed when a contradictory observation cannot be persisted', async () => {
    const session = new MemoryArea();
    const memory = WebIdentityMemory.open(session, business, tab);
    await memory.learn(firstPhone, firstPeer);
    vi.spyOn(session, 'set').mockRejectedValueOnce(new Error('Write refused'));
    await expect(memory.observe(secondPhone, firstPeer)).rejects.toThrow(
      'Write refused',
    );
    expect(await memory.hint(firstPhone)).toBeUndefined();
    expect(await memory.hint(secondPhone)).toBeUndefined();
  });

  it('disables hints and resets old state when direct observation cannot read the prior record', async () => {
    const session = new MemoryArea();
    const memory = WebIdentityMemory.open(session, business, tab);
    await memory.learn(firstPhone, firstPeer);
    vi.spyOn(session, 'get').mockRejectedValueOnce(new Error('Read refused'));
    await expect(memory.observe(secondPhone, firstPeer)).rejects.toThrow(
      'Verified contact memory unavailable',
    );
    expect(await memory.hint(firstPhone)).toBeUndefined();
    expect(session.values[key]).toMatchObject({ identities: {} });
  });
});
