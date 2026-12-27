import type { CampaignResponse } from '@assistant/contracts';
import {
  WEB_CAMPAIGN_HISTORY_LIMIT,
  WebCampaignHistorySchema,
  type WebCampaignHistory,
} from '../messaging/contracts.js';
import type { StorageArea } from '../storage/settings-repository.js';

const key = (profileId: string) =>
  'replio.webCampaignDiagnostics.v1.' + profileId;

// A fresh review owns a new buffer. Only the active business can read its
// session snapshot. The buffer is never restored as a grant or send queue.
export async function readWebDiagnostics(
  session: StorageArea,
  profileId: string,
) {
  try {
    const name = key(profileId);
    return (
      WebCampaignHistorySchema.safeParse((await session.get(name))[name])
        .data ?? []
    );
  } catch {
    return [];
  }
}

export async function recordWebDiagnostics(
  session: StorageArea,
  profileId: string,
  history: WebCampaignHistory,
  row: number | null,
  result: CampaignResponse,
  detail: WebCampaignHistory[number]['detail'],
) {
  // Project only fixed codes and a sheet row. Never store a transport response,
  // destination, identity or message. An accepted Start publishes an empty list.
  if (result.kind === 'ERROR' || result.kind === 'RESULT') {
    history.push({
      row,
      code: result.kind === 'ERROR' ? result.code : result.result,
      detail,
    });
    if (history.length > WEB_CAMPAIGN_HISTORY_LIMIT) history.shift();
  }
  const snapshot = WebCampaignHistorySchema.safeParse(history);
  if (snapshot.success) await session.set({ [key(profileId)]: snapshot.data });
}
