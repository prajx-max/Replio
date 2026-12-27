# Replio — AI Business WhatsApp Assistant

A local Chrome MV3 assistant that observes new incoming WhatsApp Web text and generates replies using your business instructions, information and chosen model API. Choose editable drafts or opt-in Auto-reply.

## Start

Use Node **24.22.1** and pnpm **11.25.0**. From this repository:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm dev:api
```

Keep the backend running. Open [model setup](http://127.0.0.1:3000/setup) in your browser. Use the exact business profile ID shown in extension settings. Choose OpenAI, Gemini, Anthropic, Groq, DeepSeek, OpenRouter, Mistral AI, xAI, Together AI or **Custom (OpenAI-compatible)**. Enter a model ID supported by your account and its API key, leave **Remember connection on this PC** checked on your trusted computer, and save. Pair once using the displayed pairing code. Remembered connections retain the same key, model and pairing after a backend restart. **Test model connection** makes one short paid-provider request only when clicked.

For another provider, choose **Custom (OpenAI-compatible)** and enter its **API base URL**, such as `https://api.example.com/v1`. Replio appends `/chat/completions`; the provider must support that API and return the required JSON reply. Use the exact **Model ID** from the provider, including an organization prefix if required. Start with **JSON mode**. If the model rejects that option, choose **Prompted JSON (without JSON mode)**, save and test again. Invalid or incomplete model output is never used as a customer reply. Custom endpoints require a public HTTPS hostname on port 443; local/private network servers and providers using other API protocols are not supported by this option.

Enter a new key when changing providers or the custom base URL. Leaving the key blank reuses it only for the same provider and destination. After installing this provider update, restart the backend, refresh setup, and reload the extension to use the new choices.

1. Open Chrome's `chrome://extensions`, enable Developer mode and load unpacked `apps/extension/dist`. If already installed, reload the extension and WhatsApp tab to apply the new content script and permissions.
2. Open the extension's **Business settings**. Fill **Reply instructions** with your preferred behavior and **Business information** with verified facts. Save. Keep real keys out of both fields.
3. Paste the backend pairing code into the AI connection section. Choose whether new incoming messages may be sent automatically to your selected provider for suggestions, then click **Connect AI backend**. Without that opt-in, use the workspace's explicit generation button.
4. Open WhatsApp Web and select a chat. Wait for **Chat ready**. Existing messages are ignored. A new incoming text can generate a suggestion using the selected profile.
5. **Draft only** is the default: review/edit, click **Insert into WhatsApp**, then send from WhatsApp. For automatic sending, choose **Business settings → Reply preferences → Auto-reply**, check **Allow automatic sending without review**, and **Save changes**. Keep WhatsApp in the active tab unless background replies are enabled, and wait for Chat ready before the next incoming message. Existing messages are ignored when saving the mode.

Auto-reply generates, inserts and clicks WhatsApp's native Send button for new incoming text without a Generate/Insert/Send click. Missing confirmed facts receive a fixed standard fallback instead of an unsupported model answer. Manual draft tools remain optional. With background replies off, it stops for an inactive/hidden tab. In every mode it stops for a changed source/chat, an existing operator draft, a later operator reply, working hours or cooldown restrictions. Use **Pause auto-reply for this chat** for human takeover; only explicit Resume releases it. Uncertain attempts are never automatically retried. “Sent to WhatsApp” means the composer cleared, not verified network delivery. DOM changes can still require selector updates under diagnostics.

The adapter follows equivalent editor remounts within the same footer after writing its own reply into an empty composer. Paragraph/line-break representations, emoji alt text and nonbreaking spaces are compared as displayed text; real editing cancels sending. An existing draft is never adopted just because its words match the suggestion. Clear an old stuck draft once after upgrading; subsequent eligible new messages send automatically while the chat stays active.

Messages arriving close together show **Waiting to reply…** and resume automatically after the cooldown, using only the latest pending message. Change **Reply preferences → Minimum time between replies (seconds)** to adjust the interval (default 10; 0 disables the cooldown). Keep the intended chat selected until its reply finishes. Pause, chat/settings changes, reconnect and restart cancel queued work; they never replay old messages. Intervals longer than the source's automatic reply window produce an explanatory notice rather than an indefinite wait.

The observer keeps its live message boundary when the service worker restarts. Startup recovery reannounces the existing observer instead of resetting it; each new message registers its current context before generation. Replacing a sent row with the same unique public ID does not make the next incoming row disappear. Ambiguous or unanchored list replacements still rebaseline conservatively. No continuous keepalive or historical-message replay is added.

To let the assistant choose the next chat, enable **Business settings → Reply preferences → Auto-reply → Open new unread chats automatically**, then **Save changes**. Keep WhatsApp Web open with the chat list present; it must be active unless background replies are enabled. Once the side panel says **Watching the chat list for new unread messages**, a fresh unread count can open its conversation, mark it read and trigger a reply. If two chats receive texts together, the second waits while the first reply is being generated and sent.

To answer conversations that **already have unread badges**, also check **Include chats that are already unread** and save. Return to WhatsApp Web and keep the chat list visible. The assistant works through the initially displayed unread chats one by one and answers the newest verified incoming text in each. Opening the chat can mark the entire conversation read. The side panel shows the queued count and tells you if a draft or dialog needs attention. You can leave the currently selected chat empty.

With background replies off, switching to Business settings or another tab pauses this pass. Returning to WhatsApp resumes the unopened candidates after checking their current identities and badge counts. A chat already opened by the assistant is never added back automatically. Manual interaction with the chat list or conversation cancels the pass. Diagnostics report the last visible list's detected row and numeric-badge counts, even while WhatsApp is hidden.

With the existing-unread option off, monitoring starts from the current counts and waits for new arrivals. The worker checks takeover and business hours before navigating. If the destination or its unread boundary cannot be verified, the workspace asks for manual review.

When WhatsApp briefly detaches a chat row during a reorder, Replio can follow the unread count change once it verifies the row's identity again. It can also resume an unopened candidate after a brief sidebar replacement within the original reply window. If a visible unread chat is skipped, the workspace and diagnostic report show the reason when available.

## WhatsApp Send diagnostics in 0.8.1

Numbered menus and other multiline replies should keep their line breaks in WhatsApp. If the editor changes the text, Replio stops before clicking Send. A `DRAFT_MISMATCH` in the diagnostic report means you should compare the draft with the suggested reply, including its line breaks.

Open **Business settings → WhatsApp adapter diagnostics**. The Send row shows **Idle · Message box empty** when WhatsApp is waiting for text. To check detection without sending, type a few letters in a test chat, check for **Ready**, then clear the text. A draft left by an earlier attempt needs manual review. Clear or send it yourself before testing a fresh incoming message. Replio never adopts an existing draft or retries an uncertain click.

If the row says **Missing with draft**, **Multiple matches** or **Unavailable**, keep the draft in place and copy the structural report. Its `sendControl` and `currentReply.deliveryReason` distinguish the current interface from the outcome of the last send attempt. The report excludes the text of the draft. The built-in selector pack updates to v8 automatically. Customized packs retain their existing selectors.

## Replio 0.8.0

Restart the backend, reload Replio in `chrome://extensions`, and refresh WhatsApp Web once. Existing profiles keep their previous behavior. In **Business settings** choose the features for this business and click **Save changes**. Keep the backend connected for AI fallback and for the check before opening an unread chat.

1. **Conversation memory** → **Remember recent replies** includes up to five recent exchanges from the same chat when a question goes to the AI provider. It starts with three exchanges and 30 minutes. Only confirmed automatic sends advance memory. The side panel's **Reset memory for this chat** also cancels the current pending reply. Pausing clears the conversation. Browser exit clears session memory.
2. **Intelligent menu** → **Show a menu after greetings** offers up to eight numbered options. Customize the welcome, labels, comma-separated matching phrases and replies. The sample menu offers tracking guidance, a callback and other questions. A callback goes to **Admin follow-ups**. The business handles the call. The tracking option does not contact ProcessZone. Customers can type a question directly or type “menu” to start over. A number only selects an option after Replio has sent a menu automatically in that chat, within the configured session length. Manual drafts cannot confirm a WhatsApp send.
3. **Semantic cache** → **Reuse approved answers** lets you add up to 50 public FAQs. Enter verified numbers and prices under **Business information** first. Try another phrasing in **Test a question locally** before saving. An eligible standalone AI response may also appear for review when saving customer questions is enabled. Review and remove personal details before approving. The cache returns the approved wording verbatim. It uses a local vocabulary and similarity scoring, so unfamiliar wording and ambiguous matches can fall through to AI. Avoid personal results, time-sensitive information, credentials, IDs and links. Existing answers need reapproval after material business edits or expiry.
4. **AI usage & savings** counts local menu, callback rule and cache results and AI generation requests. Enter an estimated average cost and currency to see potential savings. This estimate assumes one avoided AI request per local generation. It includes drafts and retries. Your provider's billing records remain the source of actual charges.

## Background replies and overnight use

In **Business settings → Reply preferences → Auto-reply**, enable **Allow automatic sending without review**, then **Reply while WhatsApp is in the background**, and save. Keep one WhatsApp Web tab open, Chrome running and the backend connected. Replio can reply while you use another tab, without switching focus back to WhatsApp. Enable **Open new unread chats automatically** as well to process other chats. Background mode requires exactly one WhatsApp tab to avoid competing observers; close extra WhatsApp tabs before using it. Existing unread chats still require their separate option.

For overnight use, also enable **Keep computer awake while Replio runs**, allow Chrome's optional permission and save. This requests prevention of sleep caused by inactivity while background mode and its WhatsApp tab are available. The screen may dim or turn off. Turn the setting or assistant off to release the request. Closing WhatsApp, disconnecting the business or removing the permission also releases it. This does not override manually choosing Sleep, shutdown, lid-close policies or an OS policy that ignores wake requests. Chrome, the backend and internet access must remain available.

Replio temporarily disables automatic memory discarding for its eligible WhatsApp tab and restores that tab's previous setting when background mode ends. Chrome or WhatsApp can still freeze, unload or disconnect the page; timers can be delayed in the background. After a freeze or reload, existing mounted messages are baselined rather than replayed. An always-on service is needed for operation while the laptop is actually asleep or off; this extension does not provide that service.

If Chrome starts before the backend, Replio can hold an eligible unread chat for up to a minute while the backend starts. It checks the badge again before opening the chat. If the wait expires and **Include chats that are already unread** is enabled, reload WhatsApp to start a new scan of visible unread badges.

If a reply is missed, copy **Business settings → WhatsApp adapter diagnostics** after a fresh test message, before reloading or changing the selected chat. The report shows backend connection, current generation and delivery status, browser eligibility and message observation counts. It excludes customer text and keys. `WORKER_ACCEPTED` acknowledges receipt of the event.

## Admin follow-ups

Open **Admin follow-ups** from the assistant sidebar or Business settings. Callback requests, answers requiring human help and model failures appear here with a chat label, reason, saved time and **Open / In progress / Resolved** status. Use the chat label to find the customer in WhatsApp and message or call personally, then mark the entry resolved. Reopen an entry if more work is needed. Status changes apply to the inbox; use the existing per-chat Pause/Resume control when taking over a conversation.

Callback requests are recorded immediately even when another reply is pending. The assistant acknowledges a successful save with “I’ve added your request to the admin follow-up inbox for manual review.” It replaces unsupported promises such as “Our team will reach you soon” with this truthful wording. If saving fails, it asks the customer to contact the team directly. Check the inbox regularly: this release records work locally and does not send a separate team notification or arrange a callback.

To use your own acknowledgement, open **Business settings → Follow-up reply**. Enter **Saved follow-up reply**, or click **Use suggested reply** for “Our team will reach out to you soon.” Confirm **Our team will handle saved follow-ups and contact customers as promised**, then save. This per-business confirmation records your team's commitment to handle the inbox. The text is sent exactly as written after a successful save. Blank or unconfirmed text keeps the localized standard acknowledgement. Reply instructions do not control this message. Keep the reply to short plain text without links, exact times/prices or claims that a team was already notified. If saving the request cannot be confirmed, the fixed manual-contact response is always used.

The inbox is saved in this Chrome profile on this PC and survives worker/browser restarts. By default it retains the chat label, reason and status, with phone identifiers masked. To retain exact queries, enable **Business settings → Privacy & storage → Save customer questions in follow-ups on this PC**, then save. Turning this off removes previously saved questions. **Follow-up retention (days)** defaults to 30 and can be changed from 1 to 365; expired entries are removed on the next inbox read/write. Capacity is 512 unexpired entries; a full inbox shows an error rather than claiming a new request was saved.

## Separate Business contact preview (0.11.2)

The regular extension in `apps/extension/dist` stays on 0.11.0. The separate **Business preview** in `apps/extension/dist-business` keeps the same reviewed campaign flow. For a saved Business account with a matching name and no usable number in Contact info, it can open the top **Edit contact** pencil, read the number and use **Back**. It never saves or changes the contact. On the English layout with separate Country and Phone fields, it waits for WhatsApp to confirm the phone is on WhatsApp. A mismatch skips the row before typing. An editor that cannot be safely exited stops the run for review.

For a check without sending, put the saved Business contact first in a test sheet. Choose **Campaigns → WhatsApp Web**, upload the file, review the preview and confirm consent. Click **Test contact verification** and keep WhatsApp active until the check finishes. Replio opens the first eligible row, then shows the row number and result on the Campaigns page. It leaves the composer empty and makes no send attempt. **Start campaign** runs a fresh review and checks the recipient again. A successful check does not confirm delivery.

Run `pnpm build` to produce both versions. Use `pnpm exec playwright test e2e/web-campaigns.spec.ts -g "Business pencil|Business drawer|Business verification only"` to exercise the simulated Business cases. The two fixture folders are for automated tests only.

For an optional manual check, load `apps/extension/dist-business` unpacked in a separate Chrome test profile with a test account. Keep only one Replio extension active per profile. A different unpacked extension has its own settings, pauses, opt-outs and prior-attempt records. Use a new test workbook with consenting test recipients only. Do not replay old campaigns in this separate installation.

## Spreadsheet campaigns in Replio 0.11.0

### WhatsApp Web (experimental)

Use this option for people who have agreed to receive these messages. [WhatsApp warns against automated bulk messaging](https://faq.whatsapp.com/361005896189245/). Account restrictions are possible even if you have a verified business. The official API sender is still available separately.

1. Sign in to the correct business account in **one** WhatsApp Web tab. Leave the message box empty. Open **Replio → Campaigns → WhatsApp Web**. A new Web setup needs no API credentials, Meta templates, AI model or local backend. If this profile has a campaign API pairing, run the updated local backend so it can check its prior attempts and opt-outs.
2. Import a values-only Excel workbook (`.xlsx`) or UTF-8 CSV. Use **Mobile Number**, **Consent** and **Message** as column names. Use international numbers stored as text or select **Use India (+91)** for local Indian mobile numbers. Put **Yes** only on rows with permission. Mark withdrawals under **Manage opt-outs**. Exclude any paused contacts that cannot be matched by number.
3. Choose **Message column** for literal text from each row. Check the preview, including the country codes. Correct any flagged whitespace in the file. Close Contact info, confirm the account, consent and preview, then click **Start campaign** once.
4. Keep the campaign page open and WhatsApp Web active. Open the controls in a separate window to pause or stop. Avoid using the WhatsApp tab during a run. Phone numbers may appear in browser history. Closing the controls prevents later rows from running. A click already made cannot be recalled.
5. Download the report before closing the page. **Sent in WhatsApp Web** means an outgoing message appeared in the chat. Delivery and reading are unconfirmed. Replio skips a row when the number is missing, ambiguous or different. Check the last chat manually after any uncertain result. Replio stops and never automatically retries that click.

While **Campaign active** appears, Replio pauses normal replies and opens each reviewed number by phone link in the same WhatsApp tab. WhatsApp reloads for each link and can take up to 45 seconds to open a conversation. Replio verifies the full number before typing, using Contact info when needed, and checks the exact draft before pressing Send. Existing drafts stay untouched.

**Contact number unavailable** means WhatsApp did not expose usable proof of the recipient. **Unverified number** means Replio could not match the open chat to the reviewed number. Replio allows about 12 seconds for verification after the conversation loads. If the number remains unverified, it skips that row before typing. It can close the drawer it opened after checking the same chat and empty message box. Each following row gets its own phone link and verification.

**Chat paused** means an operator has paused this contact. Replio skips that row before typing, keeps the pause in place and continues with eligible rows. Only use **Resume auto-reply for this chat** if you want automated replies for that contact again. Pausing the entire campaign still pauses the queue.

**Completed** with zero remaining means every eligible row has an outcome, including any skipped recipients. The last Contact info panel may still be open in WhatsApp. Check Needs review and the downloadable report for unsent rows.

After a confirmed Web send, Replio can automatically remember a phone number's independently verified opaque chat ID. While Chrome is running, subsequent reviewed campaigns for that business in the same WhatsApp tab can reuse the match for up to 24 hours, even when Contact info has stopped displaying the number. Replio rechecks the current visible chat ID before inserting and sending the message. Direct phone verification continues to work for first-time recipients. If a new contact shows neither a verifiable number nor a previously verified matching ID, the row is skipped and the batch continues. Memory contains salted fingerprints only and is cleared when the browser session ends.

If an older version stopped with text in the message box, check the chat for an outgoing copy. Discard only the duplicate draft you recognize. Save your report and exclude any contact you already messaged manually. When you review the same sheet in the same business and Chrome profile, **Prior attempt** protects recorded attempts, including uncertain sends.

To check a saved contact without sending a message, click the chat name in WhatsApp. Check **Business settings → WhatsApp adapter diagnostics → Contact info**. **Number visible** means Replio can read the number in the open panel. A campaign checks the spreadsheet number separately. Close Contact info after this check.

For a failed Web campaign, open **Business settings → WhatsApp adapter diagnostics → Copy structural diagnostic report** before starting another batch. The `webCampaign` section shows up to five recent row numbers, outcomes and check results for the current business in this browser session. It excludes phone numbers, names and message text. The `contactInfo` and `sendControl` entries describe the currently open chat. An empty message box is normal between sends.

Duplicate protection and opt-outs are local to this Chrome profile and business. They do not follow you to a new device. Reviews expire after an hour and are discarded if the extension worker restarts. Reload the file and check the preview again to start a new run.

### WhatsApp Business API

Restart the updated local backend, reload the unpacked extension in `chrome://extensions` and choose **Campaigns ↗** in the side panel or Business settings. You can preview **Sample CSV** before connecting. The example rows are fictional and for preview only. Sending uses the WhatsApp Business Cloud API. You do not have to save contacts, open WhatsApp Web, enable Auto-reply or connect an AI provider.

1. Choose **Set up a sender**. On the local backend page, enter the phone number ID, WhatsApp Business Account ID and a Meta access token permitted to read the account and templates and send messages. Save, copy the **campaign pairing code** into Replio, then click **Connect sender**. Check the displayed sender. For a paired sender use **Use saved connection**.
2. Upload a values-only `.xlsx` or UTF-8 comma-separated `.csv`. In Google Sheets use **File → Download** to export either format. Use unique headings such as `Name`, `Mobile Number`, `Message`, `Consent` and `Order`. Keep numbers, IDs and dates as text. Remove hidden rows, sheets, columns and formulas first. Limits are 5 MiB, 2,000 data rows across the file and 50 columns per sheet.
3. Pick the worksheet and phone column. Include the country code, ideally prefixed by `+`. If **Needs country code** appears and the local numbers are Indian mobiles, click **Use India (+91)**. This handles 10 digits starting with 6–9, including numbers beginning with 91, and an optional leading trunk zero. Existing full international numbers keep their country codes. For local numbers from multiple countries, supply international numbers in the file. Check every destination in the preview.
   - **First message** works for unsaved numbers even if you have never chatted. Choose an approved Meta template, then map its numbered fields to columns. Check the rendered preview. The template supplies the wording. Supported templates have a text body, optional static text header and footer, and up to 20 consecutive numbered body fields.
   - **Message column** sends a separate free-form reply per row. **Write a message** lets you compose shared text such as `Hello {{Name}}, order {{Order}} is ready.` Both require an open customer service window for every recipient.
4. Use only consenting recipients. Under the [WhatsApp Business Messaging Policy](https://business.whatsapp.com/policy), start conversations with approved templates. Free-form replies require an open 24-hour window after the customer's latest message to that sender. You must verify this yourself. Exclude paused chats and opt-outs, including any that Replio cannot match to a phone number. Record withdrawals under **Manage opt-outs**. No webhook updates these lists or windows automatically.
5. Inspect **Needs review**. Recognized consent columns require an affirmative value such as `Yes`. Conflicting duplicates and rows without permission are skipped. **Review campaign** checks prior attempts and saved opt-outs without sending. Confirm the sender, recipients and content, then choose **Start campaign**. Meta charges may apply. Keep this page and the backend open during the run. Pause and Stop allow an in-flight request to finish. Reviews expire one hour after loading the sender or refreshing templates.
6. **Download report** before leaving. It contains row numbers, masked phone endings and outcomes. **Accepted by Meta** confirms API acceptance only. Investigate unconfirmed attempts with Meta before sending again. Closing or reloading the page discards the list and stops further sends. To continue, reload the spreadsheet and review again.

The extension reads the file locally and sends selected rows to the local backend for review. Campaigns never use the AI model. The backend submits each approved row separately to Meta. Replio stores salted fingerprints of opt-outs until removed and suppresses repeats of accepted or uncertain attempts for 30 days by default. Set `CAMPAIGN_RETENTION_DAYS` to 1–365 before starting the backend to change retention for new attempts. Protect `replio-campaigns.db` and the optional private, unencrypted `.env.whatsapp` file used by **Remember connection on this PC**. Losing the database also loses opt-outs and duplicate protection. **Disconnect** forgets the Chrome pairing. **Remove connection** on the local setup page revokes the backend pairing.

## Keys and privacy

The API-key field belongs to the local backend page. Keys are sent only to that loopback backend, loaded into its process environment and used for requests to the selected provider destination. They are cleared from the input after submission and are never returned to the extension or stored in browser storage. **Remember connection on this PC** saves credentials and pairing in the Git-ignored backend `.env.connections` file, restricted to the current user and SYSTEM on Windows (mode 0600 on other platforms). This is environment configuration, not encrypted storage: keep the file private, exclude it from shared backups and do not copy it to other businesses. Uncheck Remember for session-only storage; that choice requires setup and pairing again after restart. **Remove this model key and revoke pairing** deletes the saved connection and revokes its capability. Optional `.env` startup configuration is documented in `.env.example`; never commit either environment file.

Upgrading from 0.3.3: old session-only keys/pairings cannot be recovered after they have expired. Configure and pair once with Remember checked. The desktop backend shortcut can then be used after restarts without repeating setup. An UNAUTHORIZED notice now opens setup for the correct business; it never bypasses pairing. A backend restart does not replay messages received while it was unavailable; test with a fresh incoming message.

The extension stores business settings, operator-approved public FAQs, usage counters, a profile-scoped pairing capability, hashed deduplication and delivery metadata, per-chat pauses and local admin follow-up records. Live text stays in memory unless you enable follow-up question storage or explicitly publish an FAQ to your own business cache. Turning off follow-up storage removes saved inbox questions. Delete approved FAQs separately. With memory enabled, eligible recent turns stay in Chrome session memory and may accompany a new AI request. Screening for personal information is approximate. Review approved content and provider data policies before enabling these features.

## Development and verification

```sh
pnpm exec playwright install chromium
pnpm check
```

On Linux, install browser dependencies with `pnpm exec playwright install --with-deps chromium`. `pnpm check` includes formatting, lint, strict types, unit/integration tests, production/fixture builds and Chromium workflows including a simulated campaign. Individual commands are `pnpm format`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, and `pnpm test:e2e`.

Production output is `apps/extension/dist`; `dist-fixture` is only for synthetic browser tests and must not be installed for real use. The backend's compiled entry is `apps/api/dist/server.js`.

## Scope

Implemented: new incoming-text adapter, startup/chat-switch baselines, diagnostics, editable instructions and business information, nine provider integrations plus custom compatible endpoints, backend key-entry interface, pairing, guarded suggestions, approved insertion, opt-in web Auto-reply and persistent chat pause. The optional bakery preview is fictional and cannot insert or send.

This is a local development release. Structured output and exact-number/URL guards reduce unsupported answers but do not prove semantic truth. Auto-reply intentionally removes review for eligible replies. Use verified business facts and test the instructions in your own test chat. Business information remains an operator-entered knowledge record. Live Sheets sync, shared backend ticketing, external notifications, follow-up alarms, multi-profile creation, production hosting and official API auto-replies remain roadmap work. The official sender handles reviewed campaigns only. No real WhatsApp account or paid model key is used by automated tests.

See [architecture](docs/ARCHITECTURE.md), [release report](docs/WHATSAPP_AI_RELEASE_REPORT.md), [manual checks](docs/MANUAL_TEST_PLAN.md), and [implementation plan](docs/IMPLEMENTATION_PLAN.md). The supplied workflow is preserved as reference in `docs/BUILD_WORKFLOW_SOURCE.md`; embedded prompts do not authorize unrelated external actions.

After updating, click Reload for Replio — AI Business Assistant in `chrome://extensions`, confirm version **0.11.0**, then reopen Campaigns and reload WhatsApp. Restart the updated backend if you already paired a campaign API sender. If recovery reports unavailable, check Chrome → extension Details → Site access allows https://web.whatsapp.com. Keep the backend running for AI generation. Opening Business settings checks the saved local backend connection after a worker restart.
