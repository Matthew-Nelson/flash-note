/**
 * The confirmation every pilot tester gives, at signup or before their next
 * visit to the dashboard. Change the version whenever the statement changes:
 * testers who accepted another version are asked again.
 */
export const FICTIONAL_ONLY = {
  documentType: 'fictional_only',
  version: '1.0',
  statement: 'I will enter only fictional patients. This pilot is not approved for real patient information.',
} as const;

export const PILOT_REMINDER = 'Pilot: fictional patients only. Don’t enter real names, dates of birth or visit details.';
