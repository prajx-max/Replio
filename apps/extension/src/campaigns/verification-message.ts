import type { Verification } from '../messaging/campaign.js';
import { describeFailure } from './runner.js';

export function verificationMessage({ response, detail }: Verification) {
  if (response.kind === 'OK')
    return detail === 'EDITOR_CONFIRMED'
      ? 'Number verified via Edit contact. No message was sent.'
      : 'Number verified in WhatsApp Web. No message was sent.';
  if (response.kind === 'RESULT' && response.result === 'WEB_PAUSED')
    return 'This chat is paused. No message was sent.';
  switch (detail) {
    case 'NUMBER_MISMATCH':
      return 'The WhatsApp number differs from this row. Check the spreadsheet and the selected chat.';
    case 'EDIT_UNAVAILABLE':
      return 'Replio could not identify the Edit button in the Contact info header.';
    case 'EDITOR_NOT_OPENED':
      return 'The Edit button was found, but the contact form did not open.';
    case 'EDITOR_FIELDS_UNVERIFIED':
      return 'Edit contact opened, but Replio could not verify the name, country or phone field.';
    case 'EDITOR_RETURN_FAILED':
      return 'Replio could not return to Contact info. Check the open form before continuing.';
    default:
      return response.kind === 'ERROR'
        ? describeFailure(response, true)
        : 'Contact verification failed. No message was sent.' +
            (detail ? ' (' + detail + ')' : '');
  }
}
