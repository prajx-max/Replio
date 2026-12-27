import { describe, expect, it, vi, afterEach } from 'vitest';
import { AssistantPreferencesSchema } from '@assistant/contracts';
import { canApprove, localDecision, validPublicReply } from '@assistant/core';
import { ProfileEditSchema } from '../src/messaging/contracts.js';
import { mockProfile } from '../src/background/mock-profile.js';
import { createHarness, trustedSender } from './helpers.js';

const question = 'What is the price of a cake?';
const answer = 'A cake costs ₹650.';
const facts = 'A cake costs ₹650 for 500 grams';
const entry = { question, answer, approvedAt: 0, stale: false };
const assistant = AssistantPreferencesSchema.parse({
  cacheEnabled: true,
  menuEnabled: true,
  answers: [entry],
});
const profile = { ...mockProfile, businessInformation: facts, assistant };
const edit = ProfileEditSchema.parse({
  profileId: profile.id,
  expectedRevision: 0,
  name: profile.name,
  tone: profile.tone,
  defaultLanguage: profile.defaultLanguage,
  timezone: profile.timezone,
  workingHours: profile.workingHours.description,
  replyMode: 'DRAFT_ONLY',
  businessInformation: facts,
  assistant,
});
afterEach(() => vi.useRealTimers());

describe('approval and expiration', () => {
  it('requires trusted, explicit approval and retires outdated facts even when a legacy edit omits preferences', async () => {
    const h = createHarness();
    const save = (value: unknown) =>
      h.route({ type: 'SAVE_PROFILE', version: 1, edit: value }, trustedSender);
    const current = async () => (await h.repository.load()).profiles[0]!;
    expect(
      await save({
        ...edit,
        assistant: {
          ...assistant,
          answers: [{ ...entry, approvedAt: Date.now() + 1000 }],
        },
      }),
    ).toEqual({ ok: false, error: 'INVALID_REQUEST' });
    expect((await save(edit)).ok).toBe(true);
    const stored = await current();
    expect(stored.assistant?.answers[0]?.approvedAt).toBeGreaterThan(0);
    expect(localDecision(stored, 'Cake rates?', false, Date.now())).toEqual({
      source: 'cache',
      action: 'REPLY',
      reply: answer,
    });
    expect(
      (
        await save({
          ...edit,
          expectedRevision: 1,
          assistant: undefined,
          replyInstructions: 'Please reply briefly.',
        })
      ).ok,
    ).toBe(true);
    const stale = await current();
    expect(stale.assistant?.answers[0]?.stale).toBe(true);
    expect(localDecision(stale, question, false, Date.now())).toBeUndefined();
    expect(
      (
        await save({
          ...edit,
          expectedRevision: 2,
          replyInstructions: 'Please reply briefly.',
        })
      ).ok,
    ).toBe(true);
    const renewed = await current();
    expect(localDecision(renewed, question, false, Date.now())?.source).toBe(
      'cache',
    );
    expect(
      localDecision(
        { ...renewed, businessInformation: 'A cake costs ₹400.' },
        question,
        false,
        Date.now(),
      ),
    ).toBeUndefined();
  });
  it('cannot extend a past expiration by lengthening the setting without reapproval', async () => {
    vi.useFakeTimers();
    const h = createHarness();
    await h.client.request({ type: 'SAVE_PROFILE', version: 1, edit });
    const saved = (await h.repository.load()).profiles[0]!;
    vi.advanceTimersByTime(30 * 86_400_000);
    expect(localDecision(saved, question, false, Date.now())).toBeUndefined();
    const state = await h.client.request({
      type: 'SAVE_PROFILE',
      version: 1,
      edit: {
        ...edit,
        expectedRevision: 1,
        assistant: { ...saved.assistant!, expiryDays: 60 },
      },
    });
    expect(state.settings.profiles[0]?.assistant?.answers[0]?.stale).toBe(true);
  });
  it('defaults to the previous provider flow and refuses invalid menu actions and non-public answers', () => {
    expect(localDecision(mockProfile, 'Hi', false, Date.now())).toBeUndefined();
    expect(AssistantPreferencesSchema.safeParse({ choices: [] }).success).toBe(
      false,
    );
    expect(
      AssistantPreferencesSchema.safeParse({
        choices: [
          { label: 'Track', keywords: '', action: 'ANSWER', reply: '' },
        ],
      }).success,
    ).toBe(false);
    for (const value of [
      'Your application is processing.',
      'We have added your request.',
      'Our team will reach out soon.',
      'The team has been alerted.',
      'A cake costs ₹6500.',
      'Use www.private.test/info',
    ]) {
      expect(canApprove(profile, question, value)).toBe(false);
      expect(
        ProfileEditSchema.safeParse({
          ...edit,
          assistant: { ...assistant, answers: [{ ...entry, answer: value }] },
        }).success,
      ).toBe(false);
    }
    expect(validPublicReply('Use www.private.test/info', '')).toBe(false);
    expect(validPublicReply('Our team will reach out soon.', facts)).toBe(
      false,
    );
  });
  it('routes multilingual greetings and matching phrases and leaves unrelated requests to the provider', () => {
    for (const text of ['Hello!', 'ನಮಸ್ಕಾರ', 'नमस्ते', 'menu', '2'])
      expect(localDecision(profile, text, false, Date.now())?.action).toBe(
        'MENU',
      );
    expect(
      localDecision(
        profile,
        'How can I track my application?',
        false,
        Date.now(),
      )?.action,
    ).toBe('REPLY');
    expect(localDecision(profile, '2', true, Date.now())?.action).toBe(
      'CALLBACK',
    );
    expect(localDecision(profile, '3', true, Date.now())?.action).toBe('REPLY');
    expect(
      localDecision(profile, 'Please do not call me', true, Date.now()),
    ).toBeUndefined();
    expect(
      localDecision(profile, 'Are you delivering today?', true, Date.now()),
    ).toBeUndefined();
  });
});
