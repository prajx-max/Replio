import {
  AdapterConfigSchema,
  AdapterControlSchema,
  type AdapterConfig,
} from '@assistant/contracts';
import { WebRowSchema, type WebRow } from '../../messaging/web-row.js';
import { CampaignComposer } from './campaign.js';
import { WhatsAppAdapter } from './adapter.js';
import { PendingPoll } from './pending-poll.js';

let adapter: WhatsAppAdapter | null = null;
let pending = Promise.resolve();
let disposed = false;
const documentKey = crypto.randomUUID();
// Bind each operation to the original navigation, even if the page clears
// its query string later. A URL alone is never proof of the chat identity.
const navigation = new URL(
  performance.getEntriesByType('navigation')[0]?.name ?? location.href,
);
let webConfig: AdapterConfig | undefined;
let staged: { attempt: string; composer: CampaignComposer } | undefined;
let interrupted: 'INTERACTION' | 'INTERRUPTED' | undefined;
const interrupt = (event: Event) => {
  if (event.isTrusted)
    interrupted ??=
      event.type === 'pagehide' || event.type === 'freeze'
        ? 'INTERRUPTED'
        : 'INTERACTION';
};
function interruptionReason() {
  if (interrupted === 'INTERACTION') return 'WEB_INTERACTION';
  return document.visibilityState !== 'visible' ? 'WEB_TAB' : 'WEB_STOPPED';
}
const interruptions = ['keydown', 'pointerdown', 'drop', 'pagehide', 'freeze'];
for (const name of interruptions)
  document.addEventListener(name, interrupt, true);
function clearStage() {
  staged?.composer.dispose();
  staged = undefined;
}
function matchesNavigation(phone: string) {
  return (
    navigation.origin === location.origin &&
    (navigation.pathname === '/send' || navigation.pathname === '/send/') &&
    navigation.searchParams.getAll('phone').length === 1 &&
    navigation.searchParams.get('phone') === phone
  );
}
async function handleRow(command: WebRow) {
  const config = webConfig;
  if (!config || disposed) return;
  if (command.type === 'WEB_PROBE') {
    const inspector = new CampaignComposer(document, config);
    try {
      return {
        documentKey,
        // A gesture between rows returns control to the operator. Do not
        // navigate away from their chat even if its composer is still empty.
        state:
          config.campaignOnly && interrupted
            ? interrupted
            : inspector.preflight(!!command.phone),
        matches:
          !!command.phone &&
          !!config.campaignOnly &&
          matchesNavigation(command.phone),
      };
    } finally {
      inspector.dispose();
    }
  }
  if (
    !config.campaignOnly ||
    command.documentKey !== documentKey ||
    interrupted ||
    document.visibilityState !== 'visible'
  )
    return command.type === 'WEB_COMMIT'
      ? 'BLOCKED'
      : { state: 'BLOCKED', reason: interruptionReason() };
  if (command.type === 'WEB_IDENTIFY' || command.type === 'WEB_STAGE') {
    if (!matchesNavigation(command.phone))
      return { state: 'BLOCKED', reason: 'WEB_CHANGED' };
    if (command.type === 'WEB_IDENTIFY') {
      if (staged) return { state: 'BLOCKED', reason: 'WEB_CHANGED' };
      staged = {
        attempt: command.attempt,
        composer: new CampaignComposer(document, config),
      };
    }
    if (!staged || staged.attempt !== command.attempt)
      return { state: 'BLOCKED', reason: 'WEB_CHANGED' };
    const { composer } = staged;
    const state =
      command.type === 'WEB_IDENTIFY'
        ? await composer.identify(command.phone, command.knownPeer)
        : await composer.stage(command.phone, command.content.text);
    if (staged?.composer !== composer || interrupted || disposed) {
      if (staged?.composer === composer) clearStage();
      return { state: 'BLOCKED', reason: interruptionReason() };
    }
    const identity = composer.identity();
    const detail = composer.detail;
    if (state === 'READY' && identity) return { state, identity, detail };
    clearStage();
    return state === 'UNVERIFIED'
      ? { state, reason: composer.unverifiedReason, detail }
      : { state: 'BLOCKED', reason: composer.blockedReason, detail };
  }
  if (!staged || staged.attempt !== command.attempt) return 'BLOCKED';
  const { composer } = staged;
  staged = undefined;
  try {
    const state = await composer.commit();
    return state === 'SENT' && composer.confirmedPeer
      ? { state, peer: composer.confirmedPeer }
      : state;
  } finally {
    composer.dispose();
  }
}
const bridge = globalThis as typeof globalThis & {
  __universalAssistantDispose?: () => void;
};
// Re-injection replaces an old bridge instead of installing another observer.
bridge.__universalAssistantDispose?.();
const polling = new PendingPoll((request) =>
  chrome.runtime.sendMessage(request),
);
async function initialize(rebaseline: boolean) {
  if (rebaseline) polling.cancel();
  if (disposed) return;
  const response: unknown = await chrome.runtime.sendMessage({
    type: 'ADAPTER_BOOTSTRAP',
    version: 1,
  });
  const parsed = AdapterConfigSchema.safeParse(response);
  if (!parsed.success || disposed)
    throw new Error('Adapter initialization failed');
  const config = {
    ...parsed.data,
    buildVersion: chrome.runtime.getManifest().version,
  };
  clearStage();
  webConfig = config;
  if (config.campaignOnly) {
    adapter?.stop();
    adapter = null;
    return;
  }
  if (adapter) {
    if (rebaseline) await adapter.configure(config);
    else await adapter.resume(config);
  } else {
    adapter = new WhatsAppAdapter(document, config, (request) =>
      polling.request(request),
    );
    await adapter.start();
  }
}
function reset(rebaseline = true) {
  const result = pending.then(
    () => initialize(rebaseline),
    () => initialize(rebaseline),
  );
  pending = result.catch(() => undefined);
  return result;
}
const receive: Parameters<typeof chrome.runtime.onMessage.addListener>[0] = (
  input: unknown,
  sender,
  respond,
) => {
  if (
    sender.id !== chrome.runtime.id ||
    sender.url !== chrome.runtime.getURL('service-worker.js')
  )
    return false;
  const row = WebRowSchema.safeParse(input);
  if (row.success) {
    void handleRow(row.data).then(respond, () => respond(undefined));
    return true;
  }
  const control = AdapterControlSchema.safeParse(input);
  if (control.success) {
    void reset(control.data.type === 'ADAPTER_RESET').then(
      () => respond({ ok: true }),
      () => respond({ ok: false }),
    );
    return true;
  }
  if (!adapter) {
    respond({ ok: false });
    return false;
  }
  if (
    typeof input === 'object' &&
    input !== null &&
    'type' in input &&
    input.type === 'SEND_AUTOMATIC_REPLY'
  )
    void adapter
      .autoSend(input)
      .then(respond, () =>
        respond({ state: 'UNCERTAIN', reason: 'SEND_UNCONFIRMED' }),
      );
  else
    void adapter.insert(input).then(
      (ok) => respond({ ok }),
      () => respond({ ok: false }),
    );
  return true;
};
chrome.runtime.onMessage.addListener(receive);
bridge.__universalAssistantDispose = () => {
  disposed = true;
  clearStage();
  for (const name of interruptions)
    document.removeEventListener(name, interrupt, true);
  polling.stop();
  adapter?.stop();
  try {
    chrome.runtime.onMessage.removeListener(receive);
  } catch {
    /* Old extension context already invalidated. */
  }
};
void reset().catch(() => {
  /* Extension reload/offline is surfaced by worker diagnostics. */
});
