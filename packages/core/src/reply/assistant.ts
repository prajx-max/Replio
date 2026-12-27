import type {
  AssistantPreferences,
  BusinessProfile,
} from '@assistant/contracts';
import { detectCallbackRequest, detectHandoffPromise } from './handoff.js';
import { claimsUnsupportedAction } from './custom-followup.js';
import { validateGroundedReply } from './policy.js';
import { isReusableAnswer, matchSemanticAnswer } from './semantic.js';

export type LocalDecision =
  | { source: 'rule' | 'menu'; action: 'CALLBACK' }
  | {
      source: 'menu' | 'cache';
      action: 'MENU' | 'REPLY';
      reply: string;
      choiceLabel?: string;
    };

const clean = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();

export function menuText({ welcome, choices }: AssistantPreferences) {
  return [
    welcome,
    ...choices.map((choice, index) => index + 1 + '. ' + choice.label),
  ].join('\n');
}

export function menuDecision(
  profile: BusinessProfile,
  text: string,
  awaitingChoice: boolean,
): LocalDecision | undefined {
  if (detectCallbackRequest(text))
    return { source: 'rule', action: 'CALLBACK' };
  const prefs = profile.assistant;
  if (!prefs?.menuEnabled || text.length > 300) return;
  const input = clean(text);
  const greeting =
    /^(?:hi+|hey|hello|hai|good morning|good evening|namaste|namaskara|ನಮಸ್ಕಾರ|ಹಲೋ|हाय|नमस्ते|नमस्कार|வணக்கம்|హలో)(?: sir| madam)?$/u;
  const show = (): LocalDecision => ({
    source: 'menu',
    action: 'MENU',
    reply: menuText(prefs),
  });
  if (
    input === 'menu' ||
    input === 'start' ||
    (profile.behavior.greetingEnabled && greeting.test(input))
  )
    return show();
  // A standalone digit without a current menu can never request a callback.
  const digit = text
    .trim()
    .normalize('NFKC')
    .match(/^([0-9])(?:[.)!])?$/u)?.[1];
  if (digit && !awaitingChoice) return show();
  const phrase = input
    .replace(
      /^(?:hi |hello |please |i want to |i need |can you |how can i |how do i )/u,
      '',
    )
    .replace(/ please$/u, '');
  const matching = digit
    ? [prefs.choices[Number(digit) - 1]]
    : prefs.choices.filter((choice) =>
        [choice.label, ...choice.keywords.split(',')].some((alias) => {
          const key = clean(alias);
          return (
            key && !/^\p{N}+$/u.test(key) && (input === key || phrase === key)
          );
        }),
      );
  if (!matching.length) return;
  const choice = matching[0];
  if (!choice || matching.length > 1) return show();
  if (choice.action === 'CALLBACK')
    return { source: 'menu', action: 'CALLBACK' };
  return {
    source: 'menu',
    action: 'REPLY',
    ...(digit ? { choiceLabel: choice.label } : {}),
    reply: choice.reply || 'Please type your question so we can help.',
  };
}

export function validPublicReply(reply: string, businessInformation: string) {
  const text = reply
    .normalize('NFKC')
    .replace(/[’‘]/gu, "'")
    .replace(/\s+/gu, ' ');
  if (
    detectHandoffPromise(text) ||
    claimsUnsupportedAction(text) ||
    /\b(?:will|shall|'ll)\s+(?:soon\s+)?(?:reach out|contact|call|follow up|get back|be in touch)\b|\b(?:added|saved|created|recorded)\b.{0,60}\b(?:inbox|request|ticket|queue|follow-up|callback)\b|\b(?:ticket|request|callback)\b.{0,30}\b(?:created|saved|logged|recorded)\b|\b(?:password|api[_ -]?key|access[_ -]?token)\b/iu.test(
      text,
    )
  )
    return false;
  // Bare domains and non-HTTPS links cannot be checked as public resources.
  if (
    /\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b|\b(?:https?:|mailto:|tel:)/iu.test(
      text.replace(/https:\/\/[^\s<>]+/gu, ''),
    )
  )
    return false;
  // An approved answer is itself an operator-authored public record. Exact
  // amounts, dates, numbers and shared links must also appear in business facts.
  if (!/[\p{N}]|https?:\/\//iu.test(reply)) return true;
  return exactFactsInKnowledge(reply, businessInformation);
}

function exactFactsInKnowledge(reply: string, knowledge: string) {
  const tokens =
    /https?:\/\/[^\s<>]+|(?:₹|\$|€|£|INR|USD|Rs\.?)\s*\d+(?:[.,]\d+)*|[\p{N}]+(?:[.,:][\p{N}]+)*/giu;
  const facts = reply.match(tokens) ?? [];
  const known = new Set(knowledge.match(tokens) ?? []);
  return facts.every((fact) => known.has(fact));
}

export function canApprove(
  profile: BusinessProfile,
  question: string,
  answer: string,
) {
  return (
    isReusableAnswer(question, answer) &&
    validPublicReply(answer, profile.businessInformation) &&
    (!/[\p{N}]/u.test(answer) ||
      validateGroundedReply(
        {
          reply: answer,
          needsHuman: false,
          evidenceIds: ['business-information'],
        },
        profile,
        question,
      ).grounded)
  );
}

export function localDecision(
  profile: BusinessProfile,
  text: string,
  awaitingChoice: boolean,
  now: number,
): LocalDecision | undefined {
  const menu = menuDecision(profile, text, awaitingChoice);
  if (menu) {
    if (menu.action === 'CALLBACK') return menu;
    if (menu.action === 'MENU') {
      const prefs = profile.assistant;
      if (
        !prefs ||
        ![prefs.welcome, ...prefs.choices.map((c) => c.label)].every((value) =>
          validPublicReply(value, profile.businessInformation),
        )
      )
        return;
    } else if (!validPublicReply(menu.reply, profile.businessInformation))
      return;
    return menu;
  }
  const prefs = profile.assistant;
  if (!prefs?.cacheEnabled) return;
  const entries = prefs.answers.filter(
    (entry) =>
      !entry.stale &&
      entry.approvedAt > 0 &&
      entry.approvedAt <= now &&
      now - entry.approvedAt < prefs.expiryDays * 86_400_000 &&
      canApprove(profile, entry.question, entry.answer),
  );
  const match = matchSemanticAnswer(text, entries, prefs.threshold);
  if (match) return { source: 'cache', action: 'REPLY', reply: match.answer };
}
