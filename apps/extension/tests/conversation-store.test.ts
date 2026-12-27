import { afterEach, describe, expect, it, vi } from 'vitest';
import { AssistantPreferencesSchema } from '@assistant/contracts';
import {
  ConversationStore,
  CONVERSATIONS_KEY,
} from '../src/background/conversation-store.js';
import { UsageStore } from '../src/background/usage-store.js';
import { mockProfile } from '../src/background/mock-profile.js';
import { MemoryArea } from './helpers.js';

const profile = {
  ...mockProfile,
  assistant: AssistantPreferencesSchema.parse({
    menuEnabled: true,
    memoryEnabled: true,
    memoryMinutes: 1,
    memoryTurns: 2,
  }),
};
const context = {
  profileId: profile.id,
  chatKey: 'a'.repeat(64),
  titleKey: 'b'.repeat(64),
  contextId: 'first',
  chatLabel: 'Fictional',
};
const turn = {
  question: 'Which cakes do you sell?',
  answer: 'We offer fruit cakes.',
};
const empty = { menu: false, history: [] };

afterEach(() => vi.useRealTimers());
describe('session history and menu state', () => {
  it('survives worker recreation but not browser restart and cannot transfer turns between chat or business scopes', async () => {
    const session = new MemoryArea();
    await new ConversationStore(session).remember(
      profile,
      context,
      false,
      turn,
    );
    const book = new ConversationStore(session);
    expect(
      await book.read(profile, { ...context, contextId: 'reopened' }),
    ).toEqual({ menu: false, history: [turn] });
    expect(
      await new ConversationStore(new MemoryArea()).read(profile, context),
    ).toEqual(empty);
    expect(
      await book.read(
        { ...profile, id: 'another' },
        { ...context, profileId: 'another' },
      ),
    ).toEqual(empty);
    expect(
      await book.read({ ...profile, replyInstructions: 'new rules' }, context),
    ).toEqual(empty);
    const elsewhere = { ...context, chatKey: 'c'.repeat(64) };
    expect(await book.read(profile, elsewhere)).toEqual(empty);
    const rows = session.values[CONVERSATIONS_KEY] as { chatKey: string }[];
    const first = rows[0];
    if (!first) throw new Error('Session missing');
    first.chatKey = elsewhere.chatKey;
    expect(await book.read(profile, elsewhere)).toEqual(empty);
  });
  it('limits title-only conversations to their original mount, and forgets expired turns individually', async () => {
    vi.useFakeTimers();
    const book = new ConversationStore();
    const weak = { ...context, titleKey: context.chatKey };
    await book.remember(profile, weak, false, turn);
    expect(await book.read(profile, { ...weak, contextId: 'other' })).toEqual(
      empty,
    );
    vi.advanceTimersByTime(35_000);
    const next = { ...turn, question: 'Do you offer delivery?' };
    await book.remember(profile, weak, false, next);
    vi.advanceTimersByTime(26_000);
    expect((await book.read(profile, weak)).history).toEqual([next]);
    await book.remember(profile, weak, false, next);
    await book.remember(profile, weak, false, turn);
    expect((await book.read(profile, weak)).history).toEqual([next, turn]);
    await book.remember(profile, weak, true);
    expect(await book.read(profile, weak)).toEqual({ menu: true, history: [] });
    vi.advanceTimersByTime(60_000);
    expect(await book.read(profile, weak)).toEqual(empty);
  });
  it('supports menus without storing the conversation and clears unsafe turns', async () => {
    const session = new MemoryArea();
    const book = new ConversationStore(session);
    const menuOnly = {
      ...profile,
      assistant: { ...profile.assistant, memoryEnabled: false },
    };
    await book.remember(menuOnly, context, true);
    expect((await book.read(menuOnly, context)).menu).toBe(true);
    await book.remember(menuOnly, context, false, turn);
    expect(await book.read(menuOnly, context)).toEqual(empty);
    await book.remember(profile, context, false, {
      ...turn,
      question: 'My number is 1234567890',
    });
    expect(JSON.stringify(session.values)).not.toContain('1234567890');
    expect(await book.read(profile, context)).toEqual(empty);
  });
});
it('serializes aggregate counts across a worker restart with profile ownership checks', async () => {
  const local = new MemoryArea();
  const counter = new UsageStore(local);
  for (let i = 0; i < 8; i++) counter.count('one', 'cache');
  counter.count('two', 'ai');
  counter.count('one', 'rule');
  expect(await counter.snapshot('one')).toMatchObject({
    menu: 0,
    cache: 8,
    rule: 1,
    ai: 0,
  });
  const restored = new UsageStore(local);
  expect(await restored.snapshot('two')).toMatchObject({
    menu: 0,
    cache: 0,
    rule: 0,
    ai: 1,
  });
  local.values['assistant.usage.v1.one'] =
    local.values['assistant.usage.v1.two'];
  expect(await restored.snapshot('one')).toBeUndefined();
});
