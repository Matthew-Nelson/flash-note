/**
 * The confirmation every pilot tester gives, at signup or before their next
 * visit to the dashboard. Change the version whenever the statement changes:
 * testers who accepted another version are asked again.
 */
export const FICTIONAL_ONLY = {
  documentType: 'fictional_only',
  version: '1.0',
  statement: 'I’ll use fictional patients during the pilot. FlashNote isn’t ready for real patient information yet.',
} as const;

export const PILOT_REMINDER = 'We’re still in pilot, so please use fictional patients and visits only.';

export const SUPPORT_EMAIL = 'support@flashnote.co';

// The subject and body match the link on flashnote.co, so requests from both arrive alike
const REQUEST_SUBJECT = 'FlashNote pilot access request';
const REQUEST_BODY = [
  'Name:',
  'A little about me:',
  'What I would like to try:',
  '',
  'Please do not include any patient information in this email.',
].join('\r\n');

// encodeURIComponent, not URLSearchParams: mail apps read a "+" literally
export const REQUEST_ACCESS_HREF = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(REQUEST_SUBJECT)}&body=${encodeURIComponent(REQUEST_BODY)}`;
