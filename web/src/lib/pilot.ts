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
