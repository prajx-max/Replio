import {
  WebProbeSchema,
  WebRowSchema,
  WebStageSchema,
  WebCommitSchema,
  type WebRow,
} from '../messaging/web-row.js';
import type { WebIdentityHint } from '../messaging/web-identity.js';
import { fixtureBuild } from '../messaging/build.js';

export type WebTarget = { tab: number; documentKey: string };
export type WebOwner = { documentId: string; page: number };
export interface WebTransport {
  acquire(): Promise<WebTarget | 'WEB_TAB' | 'WEB_DRAFT'>;
  active(target: WebTarget, owner: WebOwner): Promise<boolean>;
  navigate(
    target: WebTarget,
    phone: string,
    initial: boolean,
    stillCurrent: () => boolean,
    owner: WebOwner,
  ): Promise<
    | 'OK'
    | 'WEB_TAB'
    | 'WEB_DRAFT'
    | 'WEB_STOPPED'
    | 'WEB_LOADING'
    | 'WEB_INTERACTION'
    | 'WEB_CHANGED'
  >;
  identify(
    target: WebTarget,
    attempt: string,
    phone: string,
    knownPeer?: WebIdentityHint,
  ): Promise<ReturnType<typeof WebStageSchema.parse>>;
  stage(
    target: WebTarget,
    attempt: string,
    phone: string,
    text: string,
  ): Promise<ReturnType<typeof WebStageSchema.parse>>;
  commit(
    target: WebTarget,
    attempt: string,
  ): Promise<ReturnType<typeof WebCommitSchema.parse>>;
  release(target: WebTarget): void;
}

const origin = fixtureBuild
  ? 'http://127.0.0.1:4174'
  : 'https://web.whatsapp.com';
const startupMs = 45_000;
const readMs = 2_000;
async function bounded<T>(
  request: Promise<T>,
  ms: number,
): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      request,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function soleTab(expectedPending?: string) {
  const matches = await bounded(
    chrome.tabs.query({ url: [origin + '/*'] }),
    readMs,
  );
  if (!matches) return;
  const [tab] = matches;
  if (
    matches.length !== 1 ||
    !tab?.id ||
    !tab.url ||
    new URL(tab.url).origin !== origin ||
    tab.discarded ||
    tab.frozen ||
    (tab.pendingUrl && tab.pendingUrl !== expectedPending)
  )
    return;
  return tab;
}
async function checkedTab(
  target: WebTarget,
  owner: WebOwner,
  initial = false,
  expectedPending?: string,
) {
  const [tab, contexts] = await Promise.all([
    soleTab(expectedPending),
    bounded(
      chrome.runtime.getContexts({
        documentIds: [owner.documentId],
        tabIds: [owner.page],
      }),
      readMs,
    ),
  ]);
  if (
    tab?.id !== target.tab ||
    (!initial && !tab.active) ||
    contexts?.length !== 1
  )
    return;
  return tab;
}
async function message(tab: number, row: WebRow): Promise<unknown> {
  return chrome.tabs.sendMessage(tab, WebRowSchema.parse(row), { frameId: 0 });
}
async function probe(tab: number, phone?: string, ms = readMs) {
  const response = await bounded(
    message(tab, { type: 'WEB_PROBE', phone }),
    ms,
  ).catch(() => null);
  // The new document may not have a listener or its adapter config yet.
  if (response == null) return;
  const result = WebProbeSchema.safeParse(response);
  return result.success ? result.data : ('INVALID' as const);
}

export const browserWebTransport: WebTransport = {
  async acquire() {
    const tab = await soleTab();
    if (!tab?.id) return 'WEB_TAB';
    const check = await probe(tab.id);
    if (
      !check ||
      check === 'INVALID' ||
      check.state === 'WAIT' ||
      check.state === 'INTERACTION' ||
      check.state === 'INTERRUPTED'
    )
      return 'WEB_TAB';
    if (check.state === 'DRAFT') return 'WEB_DRAFT';
    return { tab: tab.id, documentKey: check.documentKey };
  },
  async active(target, owner) {
    return !!(await checkedTab(target, owner));
  },
  async navigate(target, phone, initial, stillCurrent, owner) {
    if (!stillCurrent()) return 'WEB_STOPPED';
    if (!(await checkedTab(target, owner, initial))) return 'WEB_TAB';
    const current = await probe(target.tab);
    if (
      !current ||
      current === 'INVALID' ||
      current.documentKey !== target.documentKey ||
      current.state === 'WAIT'
    )
      return 'WEB_TAB';
    if (current.state === 'DRAFT') return 'WEB_DRAFT';
    if (current.state === 'INTERRUPTED') return 'WEB_STOPPED';
    if (current.state === 'INTERACTION') return 'WEB_INTERACTION';
    if (!(await checkedTab(target, owner, initial))) return 'WEB_TAB';
    if (!stillCurrent()) return 'WEB_STOPPED';
    // Navigate by number only. A draft in the URL could leak through history
    // or be applied by WhatsApp before the contact has been verified.
    const url = new URL('/send', origin);
    url.searchParams.set('phone', phone);
    const deadline = Date.now() + startupMs;
    const updated = await bounded(
      chrome.tabs
        .update(target.tab, { active: true, url: url.href })
        .then(() => true),
      startupMs,
    );
    if (!updated) return stillCurrent() ? 'WEB_LOADING' : 'WEB_STOPPED';
    let destination: string | undefined;
    while (Date.now() < deadline) {
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(250, deadline - Date.now())),
      );
      if (!stillCurrent()) return 'WEB_STOPPED';
      if (Date.now() >= deadline) break;
      const tab = await checkedTab(
        target,
        owner,
        false,
        destination ? undefined : url.href,
      );
      if (!tab) return 'WEB_TAB';
      if (tab.pendingUrl) continue;
      if (!stillCurrent()) return 'WEB_STOPPED';
      if (Date.now() >= deadline) break;
      const next = await probe(
        target.tab,
        phone,
        Math.min(readMs, deadline - Date.now()),
      );
      if (!stillCurrent()) return 'WEB_STOPPED';
      if (!next) continue;
      if (next === 'INVALID' || next.state === 'INTERRUPTED')
        return 'WEB_STOPPED';
      if (next.state === 'INTERACTION') return 'WEB_INTERACTION';
      if (next.state === 'DRAFT') return 'WEB_DRAFT';
      if (!destination && next.documentKey === target.documentKey) continue;
      if (destination && next.documentKey !== destination) return 'WEB_CHANGED';
      if (!next.matches) return 'WEB_CHANGED';
      // Keep waiting through WhatsApp's splash screen in this exact document.
      // Only a ready, empty conversation may proceed to recipient verification.
      destination = next.documentKey;
      if (next.state === 'WAIT') continue;
      if (!(await checkedTab(target, owner))) return 'WEB_TAB';
      if (!stillCurrent()) return 'WEB_STOPPED';
      if (Date.now() >= deadline) break;
      target.documentKey = destination;
      return 'OK';
    }
    return stillCurrent() ? 'WEB_LOADING' : 'WEB_STOPPED';
  },
  async identify(target, attempt, phone, knownPeer) {
    // The selected chat may be paused under a saved name or an opaque ID.
    // Never hand the page the spreadsheet message during this check.
    const raw = await bounded(
      message(target.tab, {
        type: 'WEB_IDENTIFY',
        documentKey: target.documentKey,
        attempt,
        phone,
        ...(knownPeer ? { knownPeer } : {}),
      }),
      25_000,
    );
    if (raw === undefined) return { state: 'BLOCKED' };
    return WebStageSchema.parse(raw);
  },
  async stage(target, attempt, phone, text) {
    // Unlike probes, these commands have side effects. Never redispatch on timeout.
    const raw = await bounded(
      message(target.tab, {
        type: 'WEB_STAGE',
        documentKey: target.documentKey,
        attempt,
        phone,
        content: { type: 'text', text },
      }),
      25_000,
    );
    if (raw === undefined) return { state: 'BLOCKED' };
    return WebStageSchema.parse(raw);
  },
  async commit(target, attempt) {
    const raw = await bounded(
      message(target.tab, {
        type: 'WEB_COMMIT',
        documentKey: target.documentKey,
        attempt,
      }),
      8_000,
    );
    if (raw === undefined) return 'UNKNOWN';
    return WebCommitSchema.parse(raw);
  },
  release(target) {
    void chrome.tabs
      .sendMessage(
        target.tab,
        { type: 'ADAPTER_RESET', version: 1 },
        { frameId: 0 },
      )
      .catch(() => undefined);
  },
};
