// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { AssistantPreferencesSchema } from '@assistant/contracts';
import type { AssistantClient } from '../src/messaging/client.js';
import { Options } from '../src/options/Options.js';
import { LiveWorkspace } from '../src/sidepanel/LiveWorkspace.js';
import { createHarness } from './helpers.js';

afterEach(cleanup);

const faq = {
  question: 'How can I track my card?',
  answer: 'Use the tracking number on your receipt at the courier portal.',
};
const update = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name: string) =>
  fireEvent.click(screen.getByRole('button', { name }));
async function save() {
  click('Save changes');
  await screen.findByText('Settings saved');
}

describe('Replio assistant preferences', () => {
  it('keeps new features opt-in and saves an edited menu, expiry and memory settings', async () => {
    const { client, repository } = createHarness();
    const view = render(<Options client={client} />);
    const memory = await screen.findByLabelText('Remember recent replies');
    const menu = screen.getByLabelText('Show a menu after greetings');
    for (const control of [
      memory,
      menu,
      screen.getByLabelText('Reuse approved answers'),
    ])
      expect(control).toHaveProperty('checked', false);
    expect(screen.getByLabelText('Recent exchanges')).toHaveProperty(
      'disabled',
      true,
    );
    fireEvent.click(memory);
    update('Recent exchanges', '4');
    fireEvent.change(screen.getByLabelText(/^Session length/), {
      target: { value: '45' },
    });
    fireEvent.click(menu);
    update('Welcome message', 'Welcome to our shop!');
    click('Remove choice 1');
    click('Add choice');
    const choice = within(screen.getByRole('group', { name: 'Choice 3' }));
    fireEvent.change(choice.getByLabelText('Label'), {
      target: { value: 'Gift boxes' },
    });
    fireEvent.change(choice.getByLabelText('Reply'), {
      target: { value: 'Which occasion is this for?' },
    });
    expect(
      screen.getByText(
        /Welcome to our shop! 1\. Request a callback 2\. Something else 3\. Gift boxes/,
      ),
    ).toBeTruthy();
    update('Match threshold', '95');
    update('Answer expiry (days)', '21');
    await save();
    const prefs = (await repository.load()).profiles[0]?.assistant;
    expect(prefs).toMatchObject({
      memoryEnabled: true,
      memoryMinutes: 45,
      memoryTurns: 4,
      menuEnabled: true,
      cacheEnabled: false,
      threshold: 0.95,
      expiryDays: 21,
    });
    expect(prefs?.choices[2]).toMatchObject({
      label: 'Gift boxes',
      action: 'ANSWER',
      reply: 'Which occasion is this for?',
    });
    view.unmount();
    render(<Options client={client} />);
    expect(await screen.findByLabelText('Welcome message')).toHaveProperty(
      'value',
      'Welcome to our shop!',
    );
    expect(screen.getByLabelText('Match threshold')).toHaveProperty(
      'value',
      '95',
    );
  });

  it('approves static FAQs only on save and shows stale answers after a policy edit', async () => {
    const { client, repository } = createHarness();
    render(<Options client={client} />);
    fireEvent.click(await screen.findByLabelText('Reuse approved answers'));
    click('Add answer');
    update('Question 1', faq.question);
    update(
      'Answer 1',
      'Follow this private link https://private.example/application',
    );
    click('Save changes');
    expect((await screen.findByRole('alert')).textContent).toContain(
      'public FAQ',
    );
    expect((await repository.load()).revision).toBe(0);
    update('Answer 1', faq.answer);
    expect(screen.getByText('Pending save')).toBeTruthy();
    update('Test a question locally', 'Card tracking hege madodu?');
    expect(screen.getByText('FAQ match')).toBeTruthy();
    expect((await repository.load()).revision).toBe(0);
    await save();
    const approved = () =>
      repository
        .load()
        .then((settings) => settings.profiles[0]?.assistant?.answers[0]);
    expect((await approved())?.approvedAt).toBeGreaterThan(0);
    await screen.findByText('Approved');
    fireEvent.change(screen.getByLabelText(/^Reply instructions/), {
      target: { value: 'Give a brief answer.' },
    });
    expect(screen.getByText('Stale')).toBeTruthy();
    expect(screen.getByText('No local match')).toBeTruthy();
    await save();
    expect((await approved())?.stale).toBe(true);
    fireEvent.click(screen.getByText('Stale'));
    click('Reapprove answer');
    await save();
    expect((await approved())?.stale).toBe(false);
    fireEvent.click(await screen.findByText('Approved'));
    click('Delete answer');
    await save();
    expect(await approved()).toBeUndefined();
  });

  it('requires review for an expired answer even after extending the lifetime', async () => {
    const { client, repository } = createHarness();
    await repository.update((settings) => ({
      ...settings,
      profiles: settings.profiles.map((profile) => ({
        ...profile,
        assistant: AssistantPreferencesSchema.parse({
          cacheEnabled: true,
          expiryDays: 2,
          answers: [
            { ...faq, approvedAt: Date.now() - 4 * 86_400_000, stale: false },
          ],
        }),
      })),
    }));
    render(<Options client={client} />);
    await screen.findByText('Expired');
    update('Answer expiry (days)', '14');
    expect(screen.getByText('Expired')).toBeTruthy();
    await save();
    expect(
      (await repository.load()).profiles[0]?.assistant?.answers[0]?.stale,
    ).toBe(true);
    await waitFor(() => expect(screen.queryByText('Approved')).toBeNull());
  });

  it('shows the live candidate only with question storage permission, and never approves it silently', async () => {
    const { client, repository } = createHarness();
    const withCandidate: AssistantClient = {
      ...client,
      request: async (request) => ({
        ...(await client.request(request)),
        candidate: faq,
      }),
    };
    render(<Options client={withCandidate} />);
    fireEvent.click(await screen.findByLabelText('Reuse approved answers'));
    expect(screen.queryByText(faq.question)).toBeNull();
    fireEvent.click(screen.getByLabelText(/^Save customer questions/));
    expect(screen.queryByText(faq.question)).toBeNull();
    await save();
    await screen.findByText('Suggested for review');
    expect((await repository.load()).profiles[0]?.assistant?.answers).toEqual(
      [],
    );
    click('Approve for reuse');
    expect(screen.getByLabelText('Question 1')).toHaveProperty(
      'value',
      faq.question,
    );
    expect((await repository.load()).profiles[0]?.assistant?.answers).toEqual(
      [],
    );
    await save();
    expect(
      (await repository.load()).profiles[0]?.assistant?.answers[0],
    ).toMatchObject(faq);
  });

  it('estimates savings from local replies only and makes no billing claim', async () => {
    const { client, repository } = createHarness();
    const stats: AssistantClient = {
      ...client,
      request: async (request) => ({
        ...(await client.request(request)),
        usage: { since: 1, menu: 4, cache: 3, rule: 1, ai: 2 },
      }),
    };
    render(<Options client={stats} />);
    await screen.findByText('80% local');
    expect(
      screen.getByText('Estimated savings').parentElement?.textContent,
    ).toContain('—');
    update('Estimated cost per AI request', '0.125');
    update('Currency', 'USD');
    const expected = new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: 'USD',
    }).format(1);
    expect(
      screen.getByText('Estimated savings').parentElement?.textContent,
    ).toContain(expected);
    await save();
    expect((await repository.load()).profiles[0]?.assistant).toMatchObject({
      costPerCall: 0.125,
      currency: 'USD',
    });
  });

  it.each([
    ['Menu', 'Menu reply'],
    ['Approved answer', 'Approved answer'],
  ])(
    'distinguishes %s from provider output and limits reset to the active chat',
    async (model, title) => {
      const { client } = createHarness();
      const state = await client.request({ version: 1, type: 'GET_STATE' });
      state.settings.profiles = state.settings.profiles.map((profile) => ({
        ...profile,
        assistant: AssistantPreferencesSchema.parse({ memoryEnabled: true }),
      }));
      state.live = {
        tabId: 1,
        message: { text: 'Hello', eventKey: 'message' },
        suggestion: {
          state: 'READY',
          id: 'draft',
          reply: 'Welcome',
          needsHuman: false,
          provider: 'Local',
          model,
          error: '',
        },
        status: {
          ready: true,
          context: {
            profileId: state.settings.activeProfileId,
            chatKey: 'a'.repeat(64),
            contextId: 'current',
            chatLabel: 'Test customer',
          },
          matches: {
            appShell: 0,
            chatHeader: 0,
            messageList: 0,
            incomingMessage: 0,
            outgoingMessage: 0,
            messageText: 0,
            composer: 0,
            sendButton: -1,
          },
        },
      };
      const act = vi.fn();
      const view = render(
        <LiveWorkspace state={state} busy={false} act={act} />,
      );
      expect(screen.getByRole('heading', { name: title })).toBeTruthy();
      expect(screen.getByText('Local · No AI request')).toBeTruthy();
      click('Reset memory for this chat');
      expect(act).not.toHaveBeenCalled(); // jsdom produces an untrusted event
      view.rerender(
        <LiveWorkspace
          state={{ ...state, live: null }}
          busy={false}
          act={act}
        />,
      );
      expect(screen.queryByText('Reset memory for this chat')).toBeNull();
    },
  );
});
