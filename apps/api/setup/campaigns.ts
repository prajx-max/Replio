export {};
interface Controls {
  configuration: HTMLFormElement;
  fields: HTMLFieldSetElement;
  profile: HTMLInputElement;
  phoneNumberId: HTMLInputElement;
  wabaId: HTMLInputElement;
  accessToken: HTMLInputElement;
  remember: HTMLInputElement;
  pairing: HTMLElement;
  code: HTMLInputElement;
  copy: HTMLButtonElement;
  clear: HTMLButtonElement;
  message: HTMLElement;
  storageType: HTMLElement;
  storageHelp: HTMLElement;
  copyStatus: HTMLElement;
  pairTitle: HTMLElement;
}
function control<K extends keyof Controls>(id: K): Controls[K] {
  const field = document.getElementById(id);
  if (!field) throw new Error('Missing setup control');
  return field as Controls[K];
}

const profileId = new URL(location.href).searchParams.get('profileId')?.trim();
const fields = control('fields');
const pairing = control('pairing');
const phone = control('phoneNumberId');
const waba = control('wabaId');
const token = control('accessToken');
const remember = control('remember');
const code = control('code');
const copyStatus = control('copyStatus');
const message = control('message');
let csrf = '';
let savedPhone = '';
let savedWaba = '';
const errors = new Map([
  [
    'UNAUTHORIZED',
    'Your setup session expired. Reload this page and try again.',
  ],
  ['RATE_LIMITED', 'Too many requests. Wait a minute, then try again.'],
  [
    'INVALID_REQUEST',
    'Check both numeric IDs and paste the access token without spaces or the Bearer prefix.',
  ],
  ['NOT_CONFIGURED', 'Enter your access token when connecting a new sender.'],
  [
    'CONFIGURATION_SAVE_FAILED',
    'Check that the backend can write its private environment file. The saved connection has not changed.',
  ],
]);
function announce(text: string, error = false) {
  message.className = error ? 'error' : 'success';
  message.textContent = text;
}
function hidePairing() {
  pairing.hidden = true;
  code.value = '';
  copyStatus.textContent = '';
}
function updateTokenHint() {
  token.required =
    !savedPhone || phone.value !== savedPhone || waba.value !== savedWaba;
  token.placeholder = token.required
    ? 'Paste the token from Meta'
    : 'Leave blank to keep your token';
}

function render(state: Record<string, unknown>) {
  if (
    typeof state.configured !== 'boolean' ||
    typeof state.phoneNumberId !== 'string' ||
    typeof state.wabaId !== 'string' ||
    typeof state.remembered !== 'boolean' ||
    typeof state.persistenceAvailable !== 'boolean' ||
    typeof state.pairingCode !== 'string' ||
    (state.configured && !/^[A-Za-z0-9_-]{43}$/.test(state.pairingCode))
  )
    throw new Error('Invalid setup state');
  savedPhone = phone.value = state.phoneNumberId;
  savedWaba = waba.value = state.wabaId;
  token.value = '';
  updateTokenHint();
  remember.disabled = !state.persistenceAvailable;
  remember.checked = state.remembered;
  if (!state.persistenceAvailable)
    control('storageHelp').textContent =
      'Only session storage is available. Pair again after restarting this backend.';
  control('storageType').textContent = state.remembered
    ? 'Saved on this PC'
    : 'Session only';
  hidePairing();
  if (state.configured) {
    code.value = state.pairingCode;
    pairing.hidden = false;
  }
}
async function request(path: string, data?: unknown) {
  const response = await fetch('/setup/campaigns/' + path, {
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(25000),
    ...(data === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrf },
          body: JSON.stringify(data),
        }),
  });
  const value: unknown = await response.json();
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid setup state');
  const result = value as Record<string, unknown>;
  if (!response.ok) {
    if (typeof result.error === 'string' && errors.has(result.error))
      throw new Error(result.error);
    throw new Error('Setup failed');
  }
  return result;
}
async function load() {
  if (!profileId || profileId.length > 128) {
    announce(
      'Open this page from Campaigns in the extension to select your business.',
      true,
    );
    return;
  }
  control('profile').value = profileId;
  try {
    const state = await request(
      'state?profileId=' + encodeURIComponent(profileId),
    );
    if (typeof state.csrf !== 'string' || !state.csrf)
      throw new Error('Missing session');
    csrf = state.csrf;
    render(state);
    fields.disabled = false;
    announce('');
  } catch {
    announce(
      'Could not load the campaign connection. Check the backend and reload this page.',
      true,
    );
  }
}
control('configuration').addEventListener('input', () => {
  hidePairing();
  updateTokenHint();
  announce('');
});
async function change(remove: boolean) {
  if (!csrf || fields.disabled) return;
  fields.disabled = true;
  hidePairing();
  announce(remove ? 'Removing connection…' : 'Saving connection…');
  try {
    if (remove) {
      const result = await request('clear', { profileId });
      if (result.ok !== true) throw new Error('Missing confirmation');
      phone.value = savedPhone = '';
      waba.value = savedWaba = '';
      remember.checked = false;
      updateTokenHint();
      announce('Connection removed. The campaign pairing code is revoked.');
    } else {
      const data = {
        profileId,
        phoneNumberId: phone.value,
        wabaId: waba.value,
        accessToken: token.value.trim(),
        remember: remember.checked,
      };
      token.value = '';
      const state = await request('configure', data);
      render(state);
      announce('Saved. Pair in Campaigns to check the connection with Meta.');
      control('pairTitle').focus();
    }
  } catch (error) {
    const detail =
      error instanceof Error ? errors.get(error.message) : undefined;
    announce(
      detail ??
        'This change could not be confirmed. Reload the page to check your connection.',
      true,
    );
    if (remove) message.scrollIntoView({ block: 'nearest' });
  } finally {
    token.value = '';
    fields.disabled = false;
  }
}
control('configuration').addEventListener('submit', (event) => {
  event.preventDefault();
  void change(false);
});
control('copy').addEventListener('click', async () => {
  const current = code.value;
  if (!current || pairing.hidden) return;
  try {
    await navigator.clipboard.writeText(current);
    if (code.value === current) copyStatus.textContent = 'Pairing code copied.';
  } catch {
    if (code.value !== current) return;
    code.select();
    copyStatus.textContent = 'Copy the selected code manually.';
  }
});
control('clear').addEventListener('click', () => {
  if (
    !pairing.hidden &&
    confirm(
      'Remove this WhatsApp connection and revoke the campaign pairing code?',
    )
  )
    void change(true);
});
void load();
