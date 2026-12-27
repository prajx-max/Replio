import {
  CampaignPairingSchema,
  type CampaignResponse,
  type CampaignReview,
} from '@assistant/contracts';
import { permitsDraftNow } from '@assistant/core';
import type { WebCampaignHistory } from '../messaging/contracts.js';
import type { WebStageDetail } from '../messaging/web-row.js';
import { recordWebDiagnostics } from './web-diagnostics.js';
import { businessPreview } from '../messaging/build.js';
import {
  WebCampaignMessageSchema,
  type Verification,
  type WebCampaignMessage,
} from '../messaging/campaign.js';
import type {
  SettingsRepository,
  StorageArea,
} from '../storage/settings-repository.js';
import { isTrustedPage, type Sender } from './message-router.js';
import { request } from './campaign-router.js';
import { WebLedger, paused } from './web-ledger.js';
import type { WebOwner, WebTarget, WebTransport } from './web-transport.js';
import { WebIdentityMemory } from './web-identity.js';
import {
  OpaquePeerSchema,
  opaquePeerHash,
  type WebIdentityHint,
} from '../messaging/web-identity.js';

type Grant = WebOwner & {
  profileId: string;
  revision: number;
  id: string;
  expires: number;
  pending: Map<number, string>;
  target?: WebTarget;
  initial: boolean;
  history: WebCampaignHistory;
};
type Observation = { row: number | null; detail: WebStageDetail | null };
const denied = { kind: 'ERROR', code: 'PROFILE' } as const;
const stopped = { kind: 'ERROR', code: 'WEB_STOPPED' } as const;
const invalid = { kind: 'ERROR', code: 'INVALID' } as const;
const ok = { kind: 'OK' } as const;
const skippedPause = { kind: 'RESULT', result: 'WEB_PAUSED' } as const;
const unreadablePauses = { kind: 'ERROR', code: 'STORAGE' } as const;

// A review lives only in this worker. A restart discards authority, while
// the durable attempt journal survives even an interrupted click.
export class WebCampaigns {
  private grant: Grant | undefined;
  private busy = false;
  constructor(
    private repository: SettingsRepository,
    private local: StorageArea,
    private extensionId: string,
    private transport: WebTransport,
    private session: StorageArea,
    private backend = request,
  ) {}
  owns(tabId: number) {
    return this.grant?.target?.tab === tabId;
  }
  get tabOwnerProfile() {
    // Review, a busy worker and stored row outcomes never reserve a tab.
    return this.grant?.target ? this.grant.profileId : undefined;
  }
  get running() {
    return !!this.grant?.target || this.busy;
  }
  cancel(tabId?: number) {
    const grant = this.grant;
    if (
      !grant ||
      (tabId !== undefined &&
        grant.page !== tabId &&
        grant.target?.tab !== tabId)
    )
      return;
    this.grant = undefined;
    if (grant.target) this.transport.release(grant.target);
  }
  private valid(grant: Grant) {
    return this.grant === grant && grant.expires > Date.now();
  }
  async handle(
    input: unknown,
    sender: Sender & { documentId?: string },
  ): Promise<CampaignResponse | Verification> {
    if (
      !isTrustedPage(sender, this.extensionId) ||
      sender.frameId !== 0 ||
      !sender.documentId ||
      sender.tab?.id === undefined ||
      sender.url !==
        'chrome-extension://' + this.extensionId + '/options.html?campaigns'
    )
      return denied;
    const parsed = WebCampaignMessageSchema.safeParse(input);
    if (!parsed.success) return invalid;
    const owner = { documentId: sender.documentId, page: sender.tab.id };
    const { profileId, revision, command } = parsed.data;
    const grant = this.grant;
    if (grant && grant.expires <= Date.now()) this.cancel();
    if ('id' in command) {
      if (
        !grant ||
        grant.id !== command.id ||
        grant.profileId !== profileId ||
        grant.revision !== revision ||
        grant.documentId !== owner.documentId ||
        grant.page !== owner.page ||
        !this.valid(grant)
      )
        return stopped;
      if (command.action === 'WEB_END') {
        this.cancel();
        return ok;
      }
    }
    if (this.busy) return { kind: 'ERROR', code: 'BUSY' };
    const testing = businessPreview && command.action === 'WEB_VERIFY';
    // A test owns a fresh, single-use review. It must never borrow a running
    // campaign's tab or leave a started grant available for a later SEND.
    if (testing && grant?.target) return { kind: 'ERROR', code: 'BUSY' };
    this.busy = true;
    const observation: Observation = { row: null, detail: null };
    let result: CampaignResponse | undefined;
    try {
      result = await this.process(parsed.data, owner, observation);
      if (testing)
        return {
          kind: 'VERIFICATION',
          response: result,
          detail: observation.detail,
        };
      if (
        grant &&
        this.grant === grant &&
        'id' in command &&
        (result.kind === 'ERROR' ||
          (result.kind === 'RESULT' &&
            (['UNKNOWN', 'WEB_BLOCKED'].includes(result.result) ||
              !grant.pending.size)))
      )
        this.cancel();
      return result;
    } catch {
      result = { kind: 'ERROR', code: 'STORAGE' };
      if (grant === this.grant) this.cancel();
      return result;
    } finally {
      if (testing && this.grant === grant) this.cancel();
      this.busy = false;
      if (
        grant &&
        (command.action === 'START' || command.action === 'SEND') &&
        result &&
        result !== denied
      ) {
        // A diagnostic storage failure must never change or retry the send.
        void recordWebDiagnostics(
          this.session,
          grant.profileId,
          grant.history,
          observation.row,
          result,
          observation.detail,
        ).catch(() => undefined);
      }
    }
  }
  private async process(
    { profileId, revision, command }: WebCampaignMessage,
    owner: WebOwner,
    observation: Observation,
  ): Promise<CampaignResponse> {
    const settings = await this.repository.load();
    const profile = settings.profiles.find((p) => p.id === profileId);
    if (
      !profile ||
      settings.activeProfileId !== profileId ||
      settings.revision !== revision
    )
      return denied;
    const ledger = await WebLedger.open(this.local, profileId);
    const pairKey = 'replio.campaignPair.v1.' + profileId;
    const token = CampaignPairingSchema.nullish().parse(
      (await this.local.get(pairKey))[pairKey],
    );
    if (command.action === 'SUPPRESS') {
      if (token) {
        const response = await this.backend(profileId, token, command);
        if (response.kind !== 'OK') return response;
      }
      await ledger.suppress(command.phone, command.blocked);
      return ok;
    }
    if (!settings.enabled || profile.replyMode === 'OFF')
      return { kind: 'ERROR', code: 'DISABLED' };
    if (command.action === 'WEB_REVIEW') {
      if (this.grant?.target) return { kind: 'ERROR', code: 'BUSY' };
      const pending = new Map<number, string>();
      const numbers = new Set<string>();
      const rows = new Set<number>();
      const skipped: CampaignReview['skipped'] = [];
      for (const entry of command.entries) {
        if (
          entry.content.type !== 'text' ||
          numbers.has(entry.phone) ||
          rows.has(entry.row)
        )
          return invalid;
        numbers.add(entry.phone);
        rows.add(entry.row);
        const keys = await ledger.keys(entry);
        const reason = ledger.skip(keys);
        if (reason) skipped.push({ row: entry.row, reason });
        else pending.set(entry.row, keys.attempt);
      }
      const id = crypto.randomUUID(),
        expires = Date.now() + 3600000;
      this.grant = {
        ...owner,
        profileId,
        revision,
        id,
        expires,
        pending,
        initial: true,
        history: [],
      };
      return { kind: 'REVIEW', review: { id, expires, skipped } };
    }
    const grant = this.grant;
    if (
      !grant ||
      grant.id !== command.id ||
      !this.valid(grant) ||
      !grant.pending.size
    )
      return stopped;
    const inHours = () =>
      permitsDraftNow({
        ...profile,
        workingHours: {
          ...profile.workingHours,
          outsideHoursAction: 'NO_REPLY',
        },
      });
    if (!inHours()) return { kind: 'ERROR', code: 'HOURS' };
    const testing = businessPreview && command.action === 'WEB_VERIFY';
    if (command.action === 'START' || testing) {
      if (grant.target) return stopped;
      const target = await this.transport.acquire();
      if (typeof target === 'string') return { kind: 'ERROR', code: target };
      if (
        !this.valid(grant) ||
        (await this.repository.load()).revision !== revision
      )
        return stopped;
      if (!this.valid(grant)) return stopped;
      grant.target = target;
      if (command.action === 'START') return ok;
    }
    if ((command.action !== 'SEND' && !testing) || !grant.target)
      return stopped;
    const target = grant.target;
    const { entry } = command;
    const { phone, content } = entry;
    if (content.type !== 'text') return invalid;
    const keys = await ledger.keys(entry);
    if (
      grant.pending.keys().next().value !== entry.row ||
      grant.pending.get(entry.row) !== keys.attempt
    )
      return stopped;
    grant.pending.delete(entry.row);
    observation.row = entry.row;
    const reason = ledger.skip(keys);
    if (reason) return { kind: 'RESULT', result: reason };
    const phonePause = await paused(settings, this.local, phone);
    if (phonePause === 'UNAVAILABLE') return unreadablePauses;
    if (phonePause) return skippedPause;
    // Businesses previously paired with the local API sender also have a
    // backend opt-out journal. Never treat an offline check as permission.
    if (token) {
      const check = await this.backend(profileId, token, {
        action: 'CHECK',
        entry,
      });
      if (check.kind === 'ERROR') return check;
      if (
        check.kind === 'RESULT' &&
        (check.result === 'PREVIOUS_ATTEMPT' || check.result === 'OPTED_OUT')
      )
        return check;
      if (check.kind !== 'OK') return stopped;
    }
    const current = () => this.valid(grant) && inHours();
    const valid = async () =>
      current() &&
      (await this.repository.load()).revision === revision &&
      (await this.local.get(pairKey))[pairKey] === token &&
      (await this.transport.active(target, grant)) &&
      current();
    if (!current() || (await this.repository.load()).revision !== revision)
      return stopped;
    const attempt = crypto.randomUUID();
    let memory: WebIdentityMemory | undefined;
    let hint: WebIdentityHint | undefined;
    let cachedPeer: string | undefined;
    let directIdentity: string | undefined;
    let directTitle: string | undefined;
    const currentHintMatches = async (peer: string) => {
      if (!memory || !hint || !OpaquePeerSchema.safeParse(peer).success)
        return false;
      const latest = await memory.hint(phone);
      return (
        !!latest &&
        latest.salt === hint.salt &&
        latest.peerHash === hint.peerHash &&
        (await opaquePeerHash(latest.salt, peer)) === latest.peerHash
      );
    };
    try {
      const navigation = await this.transport.navigate(
        target,
        phone,
        grant.initial,
        current,
        { page: grant.page, documentId: grant.documentId },
      );
      if (navigation !== 'OK') return { kind: 'ERROR', code: navigation };
      grant.initial = false;
      memory = WebIdentityMemory.open(this.session, profileId, target.tab);
      // A read-only test should exercise fresh proof even for a known peer.
      hint = testing ? undefined : await memory.hint(phone);
      if (!(await valid())) return stopped;
      const destination = hint
        ? await this.transport.identify(target, attempt, phone, hint)
        : await this.transport.identify(target, attempt, phone);
      observation.detail = destination.detail ?? null;
      if (destination.state === 'UNVERIFIED') {
        // A skipped row may have waited for a saved contact's details.
        // Recheck the review before allowing the next row to proceed.
        if (!(await valid())) return stopped;
        return {
          kind: 'RESULT',
          result: destination.reason ?? 'WEB_UNVERIFIED',
        };
      }
      if (destination.state === 'BLOCKED')
        return destination.reason
          ? { kind: 'ERROR', code: destination.reason }
          : { kind: 'RESULT', result: 'WEB_BLOCKED' };
      if (destination.detail === 'KNOWN_PEER') {
        // The adapter cannot grant its own fallback. The worker must have
        // supplied an unexpired fingerprint for this reviewed number.
        if (!(await currentHintMatches(destination.identity.id))) {
          observation.detail = 'HEADER_UNVERIFIED';
          if (!(await valid())) return stopped;
          return { kind: 'RESULT', result: 'WEB_UNVERIFIED' };
        }
        cachedPeer = destination.identity.id;
      } else if (
        destination.detail === 'CONTACT_INFO' ||
        (businessPreview && destination.detail === 'EDITOR_CONFIRMED') ||
        destination.detail === 'PHONE_TITLE' ||
        destination.detail === 'PHONE_ID'
      ) {
        directIdentity = destination.identity.id;
        directTitle = destination.identity.title;
      }
      // A saved name or opaque peer may be the only key for an operator
      // pause. Check it before the page ever receives the reviewed text.
      const hold = await paused(
        settings,
        this.local,
        phone,
        destination.identity,
      );
      if (hold === 'UNAVAILABLE') return unreadablePauses;
      if (!(await valid())) return stopped;
      // Stop before identity learning, message staging or a delivery claim.
      // Only an explicit SEND on a separately started batch can pass here.
      if (command.action !== 'SEND') {
        if (hold) return skippedPause;
        return directIdentity ? ok : stopped;
      }
      if (
        directIdentity &&
        OpaquePeerSchema.safeParse(directIdentity).success
      ) {
        try {
          // Fresh proof can invalidate an older association immediately,
          // but save a reusable association only after a confirmed send.
          await memory.observe(phone, directIdentity);
        } catch {
          return { kind: 'ERROR', code: 'STORAGE' };
        }
        if (!(await valid())) return stopped;
      }
      if (hold) return skippedPause;
      if (cachedPeer && !(await currentHintMatches(cachedPeer))) {
        observation.detail = 'HEADER_UNVERIFIED';
        if (!(await valid())) return stopped;
        return { kind: 'RESULT', result: 'WEB_UNVERIFIED' };
      }
      if (cachedPeer && !(await valid())) return stopped;
      const stage = await this.transport.stage(
        target,
        attempt,
        phone,
        content.text,
      );
      observation.detail = stage.detail ?? observation.detail;
      if (stage.state !== 'READY')
        return stage.state === 'BLOCKED' && stage.reason
          ? { kind: 'ERROR', code: stage.reason }
          : { kind: 'RESULT', result: 'WEB_BLOCKED' };
      if (
        stage.identity.id !== destination.identity.id ||
        stage.identity.title !== destination.identity.title ||
        !!cachedPeer !== (stage.detail === 'KNOWN_PEER')
      )
        return { kind: 'ERROR', code: 'WEB_CHANGED' };
      if (await paused(settings, this.local, phone, stage.identity))
        return { kind: 'ERROR', code: 'TAKEOVER' };
    } catch {
      return stopped;
    }
    if (!(await valid())) return stopped;
    if (cachedPeer && !(await currentHintMatches(cachedPeer))) return stopped;
    if (cachedPeer && !(await valid())) return stopped;
    if (!(await ledger.claim(keys, profile.privacy.logRetentionDays)))
      return stopped;
    // After this point even a lost response must never trigger a second click.
    try {
      if (!(await valid())) return { kind: 'RESULT', result: 'WEB_BLOCKED' };
      if (cachedPeer && !(await currentHintMatches(cachedPeer)))
        return { kind: 'RESULT', result: 'WEB_BLOCKED' };
      if (cachedPeer && !(await valid()))
        return { kind: 'RESULT', result: 'WEB_BLOCKED' };
      const result = await this.transport.commit(target, attempt);
      if (typeof result !== 'string') {
        // The first outgoing bubble may expose a peer ID that was absent
        // in a fresh saved chat. Learn it only from a confirmed send with
        // prior independent phone proof, never from a cached match.
        if (
          memory &&
          directIdentity &&
          (directIdentity === directTitle || directIdentity === result.peer)
        ) {
          try {
            if (await valid()) await memory.learn(phone, result.peer);
          } catch {
            // Keep the confirmed delivery outcome even if caching fails.
            this.cancel();
          }
        }
        return { kind: 'RESULT', result: 'WEB_SENT' };
      }
      return {
        kind: 'RESULT',
        result:
          result === 'SENT'
            ? 'WEB_SENT'
            : result === 'BLOCKED'
              ? 'WEB_BLOCKED'
              : 'UNKNOWN',
      };
    } catch {
      return { kind: 'RESULT', result: 'UNKNOWN' };
    }
  }
}
