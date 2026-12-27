# Product specification

Product name: **Replio — AI Business Assistant** (formerly Universal Business Assistant).

## Goal

One business assistant for bakeries, service centres, e-governance portals, real estate and other businesses. Profiles control knowledge sources, reply rules, languages, tone, hours, thresholds, escalation, and privacy. The original detailed requirements are in [the source workflow](BUILD_WORKFLOW_SOURCE.md).

## Required behavior

Only new incoming messages in the active WhatsApp Web chat are observed. Retrieved knowledge supplies exact facts. The assistant classifies intent and importance, proposes an editable reply in the supported customer language, and offers human takeover or ticket creation when needed.

In Auto-reply, a business may enable **Open new unread chats automatically**. With WhatsApp active, the extension can open a visible chat whose unread count increased, identify the newest incoming text below its unread separator and reply. A further option, **Include chats that are already unread**, also queues initially displayed conversations with numeric unread badges. Both modes finish one reply before opening the next chat. Manual chat opens baseline the conversation. A missing or ambiguous source requires operator review. Business instructions and information apply through the usual reply flow.

Supported initial languages: English, Kannada, Telugu, Tamil and Hindi. Preserve exact names, prices, dates, URLs and IDs. Unknown facts must trigger fallback rather than invention.

WhatsApp Web defaults to `DRAFT_ONLY`, with explicit user send. The user authorized a distinct, explicitly opted-in `AUTO_REPLY_WEB` mode on 2026-11-01. It sends eligible replies only for fresh incoming text in the active chat, with source binding, duplicate reservation and persistent per-chat pause. `OFF` disables actions. `AUTO_SAFE_OFFICIAL_TRANSPORT` remains reserved for the future official transport.

## Priority and process flow

HIGH includes payment failures, refunds, complaints, privacy concerns, damage and urgent unresolved issues. FOLLOW_UP includes processes, status, callbacks, quotes and document clarification. NORMAL includes price, availability, product details, hours and greetings. Labels belong to the extension.

Process enquiries first produce an acknowledgement draft. Persist a ticket, attempt team notification, and schedule a configurable follow-up only after success. The default delay is approximately two minutes. A web follow-up becomes a high-priority draft and browser notification. Human takeover blocks automatic actions and requires explicit release.

If notification fails after saving a ticket, say the request was saved for manual review. If saving itself fails, do not claim it was saved. A notification receipt alone does not establish that a callback is guaranteed; callback wording must match the business's verified policy.

## Screens and sources

Popup: enable, active profile, connection/sync status and mode. Side panel: active chat, latest message, language, intent, priority, confidence, citations, draft editor, insert/send, ticket, takeover and follow-up state. Options: profiles, Sheets connection, mapping, languages, hours, rules, privacy and validated import/export. Separate important-query inbox and diagnostics.

Initial providers are static JSON, Apps Script JSON, and public Sheets. The mapping wizard previews ten rows, suggests and allows correction of mappings, reports every invalid row and saves mappings by profile. Cache last-known-good data and sync metadata.

## Current implementation boundary

The current authorized boundary includes the MV3 shell, thin WhatsApp adapter, local AI backend, model-key interface and local admin follow-up inbox, described below. The fictional bakery sample remains optional and isolated. Full retrieval, Sheets, shared backend tickets, real team notifications and scheduling are still roadmap work.

Remaining behavior is planned until the corresponding roadmap gate is verified. Contract validation is not a replacement for runtime authorization, grounding, privacy enforcement, or workflow state validation.

## Current adapter and AI release

Auto-reply offers separate backgroundReplies consent. When enabled with send consent, exactly one eligible WhatsApp Web tab can receive automatic replies and verified unread navigation while another browser tab is active. Manual insertion remains foreground-only. Optional keepAwake requires background mode and Chrome's separately granted power permission; it requests prevention of idle sleep while the eligible configuration/tab remains available and permits the display to turn off. Actual system sleep/shutdown, closed Chrome/backend, loss of connectivity, or a frozen/discarded page cannot run the assistant continuously. No hosted transport is added. Freezing cancels volatile sources and navigation; resuming baselines history.

Model setup supports OpenAI, Google Gemini, Anthropic Claude, Groq, DeepSeek, OpenRouter, Mistral AI, xAI and Together AI. A custom OpenAI-compatible Chat Completions option accepts a public HTTPS API base URL, exact model ID and backend-only key. Compatible models can use JSON mode or prompted JSON; both pass the same structured reply and grounding validation. Saved endpoint/format settings survive restart with remembered credentials. A destination change requires a new key. Local/private endpoints, alternate protocols and automatic model discovery are outside this release.

The user-authorized combined release adds live new incoming-text observation, consented/manual AI suggestions, editable business instructions/information, backend API-key setup and pairing, and guarded draft insertion. Keys stay in backend environment variables. The extension uses profile-scoped capability tokens; raw live text and generated replies remain memory-only. Automated verification uses a synthetic WhatsApp page and injected model responses.

The knowledge input is currently a single structured record containing operator-entered business information. It is not a Sheets provider, row mapper or full retrieval engine. Exact numeric/URL guards and evidence references are conservative checks, not proof that a generated answer is true. Draft only retains human review. Opt-in Auto-reply generates and sends supported replies without per-message clicks. When confirmed information is missing, the worker saves a local admin follow-up and sends a fixed localized acknowledgement only after persistence succeeds; failed saves use truthful manual-contact wording. It never automatically sends unsupported provider output. Manual generation remains a draft. Per-chat pause persists across worker restart and requires explicit resume. Real team notifications and scheduled follow-up delivery remain planned; the generator must not claim those actions succeeded.

Closely spaced new messages are coalesced into the latest pending message while another automatic request is running or a chat cooldown is active. The workspace shows Waiting to reply and continues automatically, preserving the configured interval. Reply preferences expose that interval. Queued text remains in memory, expires within the existing source freshness limit and is canceled by takeover, chat/profile/settings changes, reconnect or restart. This is live-reply throttling, not the future follow-up scheduler.

Repeated messages in the same open chat must continue to work after a completed reply or service-worker restart. A healthy content observer retains its baseline/deduplication state on worker wakeup, re-registers context and accepts only newly observed events. The worker does not restore raw text or replay past messages. A same-container row replacement can preserve continuity only with a unique previously observed public tail ID; otherwise it remains a conservative rebaseline.

Local model setup offers Remember connection on this PC, retaining the same provider/model/key and profile-scoped pairing across backend restarts in private backend environment configuration. Session-only storage remains available. No provider key is returned to the extension or stored in the browser. Removal revokes the saved connection durably; save failure must not report success or change the live connection. Old expired session-only connections require one configure/pair step on upgrade. The extension explains pairing failures separately from rejected model keys and links setup for the exact active business. New incoming messages can continue after restart without reconnecting a remembered connection; unavailable-period messages are not replayed.

Admin follow-ups capture explicit callback/human-contact requests immediately, unresolved model answers and model failures for personal admin action. The local inbox shows the scoped chat label, reason, saved time, optional question and Open/In progress/Resolved status; admins can reopen records. Default privacy saves metadata with masked phone labels. Full question storage requires a separate per-business opt-in; disabling it removes saved questions. Retention is configurable, defaults to 30 days and caps at 365. Records deduplicate by business/chat/source, survive worker/browser restart, and are visible/updateable only within their owning active profile. No notification or callback guarantee follows from a local save, and status updates do not send messages or release takeover.

Businesses may configure Saved follow-up reply separately from model Reply instructions. A nonempty valid message is used only after successful persistence and an explicit confirmation that the team will handle saved requests and contact customers as promised. The text is sent exactly as authored, allowing “Our team will reach out to you soon” as a confirmed business commitment. Empty/unconfirmed configurations retain the localized saved acknowledgement; storage uncertainty always uses the fixed direct-contact response. Completed notification claims, unsupported exact facts and unsafe template/control text are rejected. The setting does not create real notifications or schedule calls.

## Replio 0.8.0

Businesses can opt into recent chat context, a numbered menu and approved FAQ matching independently. Existing customers see the previous behavior until the business saves a change. Typing a matching phrase can open a menu action directly. Numbered responses require a confirmed menu in the same chat and expire with the session. Unrecognized options redisplay the menu. A callback uses the existing admin inbox and acknowledgement rules. Free text can continue to the selected AI provider.

A business can write, preview, approve, edit, reapprove and remove public answers. The cache never promotes an AI result automatically. Editing the business name, default language, hours, instructions or information makes prior answers stale. An ambiguous, expired, sensitive or unmatched question continues through the regular workflow. The usage view provides counts and an optional cost estimate. None of these features grants permission to send a message, open another chat or read WhatsApp history.

## Replio 0.9.0

Campaigns lets an operator import Excel or CSV files, including exports from Google Sheets, and match each consenting recipient to a message without saving contacts. Supported modes are individual message text, a shared message with column substitutions and an approved WhatsApp template with numbered fields. New conversations require templates. Free-form replies require operator confirmation of an open customer service window for every row.

The operator can inspect each number and rendered message, exclude rows and manage opt-outs. Import, pairing and review send no messages. Starting a reviewed batch uses the paired official sender exclusively. One row is submitted at a time with configurable spacing. The operator can pause, resume, stop and export masked outcomes. The page must remain open. Results distinguish submission acceptance, refusal, uncertainty and skipped rows. Customer delivery and read status are outside this release.

In extension 0.9.1, the preview offers **Use India (+91)** for local mobile numbers and shows the full number before review. The **First message** option supports opted-in recipients without a saved contact or previous conversation. It requires an approved template and any necessary column mappings. Free-form replies remain limited to a confirmed open window.

## Replio 0.10.0

An operator can separately choose WhatsApp Web for a reviewed spreadsheet of consenting recipients. The campaign page displays the risk of account restrictions and requires confirmation of the signed-in account, messages and consent. One Start authorizes the displayed batch. Web mode supports unsaved numbers without previous conversation history or a Meta API connection. Message column uses the literal text of each eligible cell, including internal line breaks. The engine does not pass it through AI.

Keep a single signed-in WhatsApp Web tab active and the controls open. Replio checks destinations, existing drafts, other operator actions, saved opt-outs and duplicate claims. It skips unverified numbers and stops on an unsafe draft or uncertain click. The report distinguishes observed outgoing messages from unverified rows, stopped attempts and unknown outcomes. A completed campaign provides no delivery or read guarantee. The operator can stop or pause the batch. No campaign starts automatically after a restart or switches to the other sender.

In 0.10.1 the campaign view explains the full WhatsApp reload for each phone link and identifies the current spreadsheet row. Replio waits through the splash screen and sidebar before verifying the visible number. The report distinguishes a loading timeout, an existing draft, a changed chat, unconfirmed text and an unavailable Send button. After a stopped batch the operator checks the last chat and reviews any remaining rows before a new Start.

In 0.10.2 the Web sender can verify a saved contact using the active conversation’s full phone-based ID. When that is unavailable it may open the selected contact’s Contact info panel to verify the phone number. A name alone never authorizes a send. A missing or conflicting number skips the row without typing. Using the WhatsApp tab during a run stops the campaign and appears separately in the report. This repair uses the same spreadsheet columns and consent checks.

In 0.10.3 the saved-contact check supports nested numbers and nonmodal Contact info panels. It skips conflicting phone lines, hidden digits and unrelated links. The structural diagnostic report includes the last five Web campaign outcomes for the active business in the current browser session. The next accepted Start clears the earlier results. Reports include no contact details or message text.

In 0.10.4 the operator can open Contact info manually and check the current panel in WhatsApp adapter diagnostics. “Number visible” indicates that the active chat name and a single readable international phone field were found. This diagnostic cannot authorize a send. The operator must close the panel after checking it so a subsequent recipient check can verify a freshly opened panel.

In 0.10.5 Replio uses the dedicated Contact info button in WhatsApp Business to verify a saved contact before typing. This also covers an empty conversation that gains a message ID on its first outgoing message. The side panel shows **Campaign active** while the campaign controls the tab. The operator should leave the tab active until the run finishes.

In 0.10.6 the Web campaign checks an operator pause against both the spreadsheet phone number and the verified identity of the active conversation before inserting text. A confirmed pause appears as **Chat paused** in the preview and report, counts as a skip and leaves that contact under operator control. The next eligible row can proceed. Unreadable pause records, changed settings, existing drafts and uncertain clicks still stop the batch. A campaign restart requires a fresh review and preserves the existing attempt journal.

In 0.10.8 a saved contact whose phone number remains unavailable or unverified after approximately 12 seconds of verification is skipped before typing. Replio can close the Contact info panel opened by the campaign if it can establish that the chat is unchanged and the message box is empty. The next eligible row proceeds after the configured inter-row delay. An existing draft, operator interaction, loss of campaign authority or uncertain send still stops the run. Campaigns retain the 0.10.6 phone-link navigation flow.

In 0.10.9 opening Contact info can rebuild the interface and invalidate the previous recipient check before typing. If the same campaign document remains under authorized control and Replio confirms a single empty message box with no blocking dialog, the row is skipped as unverified. The next reviewed phone link receives its own recipient verification. Existing drafts, operator interaction, loss of authorization and uncertain sends still stop the run.

In 0.11.0 Web campaigns can remember an independently verified number and opaque chat ID after a confirmed send using salted fingerprints in Chrome session storage, scoped to the same business and WhatsApp tab for up to 24 hours. A later reviewed row can automatically use a consistent visible chat ID that matches the remembered identity, without needing the number to be displayed again. Direct proof and a confirmed send are required to learn or refresh a match. Conflicting, missing or expired identities cannot authorize a cached send. No manual verification step is introduced.

### Business verification preview

The separate 0.11.2 build may look up a missing number in the saved Business contact editor during a reviewed Web campaign. Only the matched profile's top pencil can be used. The name, full international phone and stable conversation must agree with the reviewed row before any draft. The preview backs out without saving. Missing proof or a mismatch skips the row when safe. An unresolved editor, interference or an uncertain send requires operator review. The standard 0.11.0 build keeps its existing behavior.

After reviewing the sheet and confirming consent, the operator can choose **Test contact verification** before starting a Web campaign. The test opens the first eligible contact, checks fresh evidence and reports the spreadsheet row and verification result. It cannot write a draft, reserve a send attempt or authorize a later send. The normal campaign requires a separate Start and repeats its checks.
