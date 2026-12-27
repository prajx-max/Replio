import { z } from 'zod';
import {
  ChatKeySchema,
  ConversationTurnSchema,
  IdSchema,
} from '@assistant/contracts';
import type {
  AdapterContext,
  BusinessProfile,
  ConversationTurn,
} from '@assistant/contracts';
import { isSafeConversationText } from '@assistant/core';
import type { StorageArea } from '../storage/settings-repository.js';
import { digest } from './delivery-journal.js';

export const CONVERSATIONS_KEY = 'assistant.conversations.v1';
const turnSchema = ConversationTurnSchema.extend({
  at: z.number().int().nonnegative(),
});
const rowSchema = z.strictObject({
  profileId: IdSchema,
  chatKey: ChatKeySchema,
  contextId: IdSchema.nullable(),
  policy: ChatKeySchema,
  updated: z.number().int().nonnegative(),
  expires: z.number().int().nonnegative(),
  menu: z.boolean(),
  turns: z.array(turnSchema).max(5),
});
const rowsSchema = z.array(rowSchema).max(128);
type Row = z.infer<typeof rowSchema>;
type Conversation = { menu: boolean; history: ConversationTurn[] };
const empty = (): Conversation => ({ menu: false, history: [] });
const scope = (row: Row, context: AdapterContext) =>
  row.profileId === context.profileId && row.chatKey === context.chatKey;

// A title-only identity may be shared by two contacts. Never carry it across
// a remount, even if the user-visible contact name is unchanged.
function mount(context: AdapterContext) {
  return context.titleKey && context.titleKey !== context.chatKey
    ? null
    : context.contextId;
}
function policy(profile: BusinessProfile, context: AdapterContext) {
  return digest(
    JSON.stringify([
      profile.id,
      context.chatKey,
      mount(context),
      profile.name,
      profile.replyInstructions,
      profile.businessInformation,
      profile.defaultLanguage,
      profile.assistant,
    ]),
  );
}
function safeTurn({ question, answer }: ConversationTurn) {
  return isSafeConversationText(question) && isSafeConversationText(answer);
}

/** Chrome session memory survives an idle worker, never a browser restart.
 * The in-memory alternative keeps non-browser hosts from falling back to disk. */
export class ConversationStore {
  private pending: Promise<unknown> = Promise.resolve();
  private volatile: Row[] = [];
  constructor(private readonly session?: StorageArea) {}
  private exclusive<T>(work: () => Promise<T>) {
    const result = this.pending.then(work);
    this.pending = result.catch(() => undefined);
    return result;
  }
  private async load() {
    const raw = this.session
      ? (await this.session.get(CONVERSATIONS_KEY))[CONVERSATIONS_KEY]
      : this.volatile;
    const parsed = rowsSchema.safeParse(raw ?? []);
    const now = Date.now();
    const rows = parsed.success
      ? parsed.data.filter((row) => row.expires > now && row.updated <= now)
      : [];
    if (!parsed.success || rows.length !== parsed.data.length)
      await this.store(rows);
    return rows;
  }
  private async store(rows: Row[]) {
    const checked = rowsSchema.parse(rows.slice(-128));
    if (this.session) await this.session.set({ [CONVERSATIONS_KEY]: checked });
    else this.volatile = checked;
  }

  read(profile: BusinessProfile, context: AdapterContext) {
    return this.exclusive(async () => {
      const prefs = profile.assistant;
      if (
        profile.id !== context.profileId ||
        (!prefs?.memoryEnabled && !prefs?.menuEnabled)
      )
        return empty();
      const rows = (await this.load()).filter((row) => scope(row, context));
      const row = rows[0];
      if (
        rows.length !== 1 ||
        !row ||
        row.contextId !== mount(context) ||
        row.policy !== (await policy(profile, context))
      )
        return empty();
      const now = Date.now();
      const cutoff = now - prefs.memoryMinutes * 60_000;
      if (row.updated <= cutoff || row.expires <= now) return empty();
      return {
        menu: prefs.menuEnabled && row.menu,
        history: prefs.memoryEnabled
          ? row.turns
              .filter(
                (t) => t.at > cutoff && t.at <= row.updated && safeTurn(t),
              )
              .slice(-prefs.memoryTurns)
              .map(({ question, answer }) => ({ question, answer }))
          : [],
      };
    });
  }

  // Only called after both the native send acknowledgement and journal finish.
  remember(
    profile: BusinessProfile,
    context: AdapterContext,
    menu: boolean,
    exchange?: ConversationTurn,
  ) {
    return this.exclusive(async () => {
      const prefs = profile.assistant;
      if (
        profile.id !== context.profileId ||
        (!prefs?.menuEnabled && !prefs?.memoryEnabled)
      )
        return;
      const rows = await this.load();
      const fingerprint = await policy(profile, context);
      const current = rows.find(
        (row) =>
          scope(row, context) &&
          row.contextId === mount(context) &&
          row.policy === fingerprint,
      );
      const next = rows.filter((row) => !scope(row, context));
      const now = Date.now();
      const ttl = prefs.memoryMinutes * 60_000;
      const turns: Row['turns'] = [];
      const parsed = ConversationTurnSchema.safeParse(exchange);
      if (
        !menu &&
        prefs.memoryEnabled &&
        parsed.success &&
        safeTurn(parsed.data)
      ) {
        for (const turn of current?.turns ?? [])
          if (turn.at > now - ttl && turn.at <= now && safeTurn(turn))
            turns.push(turn);
        turns.push({ ...parsed.data, at: now });
      }
      if (menu || turns.length)
        next.push({
          profileId: profile.id,
          chatKey: context.chatKey,
          contextId: mount(context),
          policy: fingerprint,
          updated: now,
          expires: now + ttl,
          menu: menu && prefs.menuEnabled,
          turns: turns.slice(-prefs.memoryTurns),
        });
      await this.store(next);
    });
  }
  clear(context?: AdapterContext) {
    return this.exclusive(async () => {
      if (!context) return this.store([]);
      await this.store(
        (await this.load()).filter((row) => !scope(row, context)),
      );
    });
  }
}
