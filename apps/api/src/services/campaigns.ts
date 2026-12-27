import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  CampaignCatalogSchema,
  CampaignRequestSchema,
  CampaignResultSchema,
} from '@assistant/contracts';
import type {
  CampaignCatalog,
  CampaignEntry,
  CampaignResponse,
  CampaignReview,
} from '@assistant/contracts';
import type { WhatsAppTransport } from '../providers/whatsapp.js';
import type { CampaignCredentials } from './campaign-credentials.js';

const hash = (...parts: unknown[]) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex');
type Review = { id: string; expires: number; pending: Map<number, string> };
type Session = {
  owner: string;
  catalog: CampaignCatalog;
  expires: number;
  review?: Review;
};
const stale = { kind: 'ERROR', code: 'STALE' } as const;

export class CampaignService {
  private readonly sessions = new Map<string, Session>();
  private readonly busy = new Set<string>();
  private readonly db: DatabaseSync;
  private readonly salt: string;

  constructor(
    private readonly credentials: CampaignCredentials,
    private readonly api: WhatsAppTransport,
    path = ':memory:',
    private readonly retentionDays = 30,
  ) {
    if (
      !Number.isInteger(retentionDays) ||
      retentionDays < 1 ||
      retentionDays > 365
    )
      throw new Error('Invalid campaign retention days');
    this.db = new DatabaseSync(path);
    this.db.exec(`
    CREATE TABLE IF NOT EXISTS installation (id INTEGER PRIMARY KEY, salt TEXT NOT NULL);
    INSERT OR IGNORE INTO installation VALUES (1,hex(randomblob(32)));
    CREATE TABLE IF NOT EXISTS optouts (recipient TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS attempts (digest TEXT PRIMARY KEY, expires INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS by_expiry ON attempts(expires);
    `);
    this.salt = String(
      this.db.prepare('SELECT salt FROM installation WHERE id=1').get()?.salt,
    );
  }
  close() {
    this.sessions.clear();
    this.db.close();
  }

  async execute(token: string, input: unknown): Promise<CampaignResponse> {
    const parsed = CampaignRequestSchema.safeParse(input);
    if (!parsed.success) return { kind: 'ERROR', code: 'INVALID' };
    const { profileId, command } = parsed.data;
    const config = this.credentials.authorize(token);
    if (!config || config.profileId !== profileId)
      return { kind: 'ERROR', code: 'PAIRING' };
    const owner = hash(this.salt, profileId, token, config.phoneNumberId);
    const recipient = (phone: string) => hash(this.salt, profileId, phone);
    if (command.action === 'SUPPRESS') {
      this.db
        .prepare(
          command.blocked
            ? 'INSERT OR IGNORE INTO optouts VALUES (?)'
            : 'DELETE FROM optouts WHERE recipient=?',
        )
        .run(recipient(command.phone));
      return { kind: 'OK' };
    }
    if (this.busy.has(profileId)) return { kind: 'ERROR', code: 'BUSY' };
    if (command.action === 'CATALOG') {
      this.sessions.delete(profileId);
      this.busy.add(profileId);
      try {
        const catalog = CampaignCatalogSchema.parse({
          ...(await this.api.catalog(config)),
          catalogId: randomUUID(),
        });
        if (!this.credentials.authorize(token)) return stale;
        this.sessions.set(profileId, {
          owner,
          catalog,
          expires: Date.now() + 3600000,
        });
        return { kind: 'CATALOG', catalog };
      } catch {
        return { kind: 'ERROR', code: 'CATALOG_FAILED' };
      } finally {
        this.busy.delete(profileId);
      }
    }
    const session = this.sessions.get(profileId);
    const now = Date.now();
    if (JSON.stringify(command).includes(config.accessToken))
      return { kind: 'ERROR', code: 'INVALID' };
    const blocked = this.db.prepare('SELECT 1 FROM optouts WHERE recipient=?');
    const attempted = this.db.prepare('SELECT 1 FROM attempts WHERE digest=?');
    const fingerprint = (entry: CampaignEntry) =>
      hash(recipient(entry.phone), entry.content);
    // Read-only suppression check for a previously paired local business.
    // It never loads a Meta catalog, grants a review or sends a message.
    if (command.action === 'CHECK') {
      if (blocked.get(recipient(command.entry.phone)))
        return { kind: 'RESULT', result: 'OPTED_OUT' };
      const previous = this.db
        .prepare('SELECT 1 FROM attempts WHERE digest=? AND expires>?')
        .get(fingerprint(command.entry), now);
      return previous
        ? { kind: 'RESULT', result: 'PREVIOUS_ATTEMPT' }
        : { kind: 'OK' };
    }
    if (!session || session.owner !== owner || session.expires <= now)
      return stale;
    if (command.action === 'REVIEW') {
      if (command.catalogId !== session.catalog.catalogId) return stale;
      const numbers = new Set<string>();
      const rows = new Set<number>();
      const templates = new Set(
        session.catalog.templates.map((t) => JSON.stringify(t)),
      );
      const skipped: CampaignReview['skipped'] = [];
      const pending = new Map<number, string>();
      this.db.prepare('DELETE FROM attempts WHERE expires <= ?').run(now);
      for (const entry of command.entries) {
        if (
          numbers.has(entry.phone) ||
          rows.has(entry.row) ||
          (entry.content.type === 'template' &&
            !templates.has(JSON.stringify(entry.content.template)))
        )
          return { kind: 'ERROR', code: 'INVALID' };
        numbers.add(entry.phone);
        rows.add(entry.row);
        if (blocked.get(recipient(entry.phone)))
          skipped.push({ row: entry.row, reason: 'OPTED_OUT' });
        else if (attempted.get(fingerprint(entry)))
          skipped.push({ row: entry.row, reason: 'PREVIOUS_ATTEMPT' });
        else pending.set(entry.row, fingerprint(entry));
      }
      const review = { id: randomUUID(), expires: session.expires, pending };
      session.review = review;
      return {
        kind: 'REVIEW',
        review: { id: review.id, expires: review.expires, skipped },
      };
    }

    const { entry } = command;
    const review = session.review;
    const digest = fingerprint(entry);
    if (
      !review ||
      review.id !== command.id ||
      review.expires <= now ||
      review.pending.get(entry.row) !== digest ||
      review.pending.keys().next().value !== entry.row ||
      (entry.content.type === 'text' && !command.windowConfirmed)
    )
      return stale;
    review.pending.delete(entry.row);
    if (blocked.get(recipient(entry.phone)))
      return { kind: 'RESULT', result: 'OPTED_OUT' };
    // Commit before leaving the process. An interrupted request must not
    // become eligible again merely because its response was lost.
    const claimed = this.db
      .prepare('INSERT OR IGNORE INTO attempts VALUES (?,?)')
      .run(digest, now + this.retentionDays * 86400000);
    if (!claimed.changes) return { kind: 'RESULT', result: 'PREVIOUS_ATTEMPT' };
    this.busy.add(profileId);
    try {
      const result = CampaignResultSchema.parse(
        await this.api.send(config, entry.phone, entry.content),
      );
      if (result !== 'ACCEPTED' && result !== 'UNKNOWN')
        this.db.prepare('DELETE FROM attempts WHERE digest=?').run(digest);
      if (
        result === 'AUTH_ERROR' ||
        result === 'RATE_LIMITED' ||
        result === 'TEMPLATE_ERROR' ||
        result === 'UNKNOWN'
      )
        delete session.review;
      return { kind: 'RESULT', result };
    } catch {
      delete session.review;
      return { kind: 'RESULT', result: 'UNKNOWN' };
    } finally {
      this.busy.delete(profileId);
    }
  }
}
