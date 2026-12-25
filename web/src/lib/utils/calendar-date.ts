// A SQL DATE has no time zone. Anchor both parsing and formatting to UTC.
export function formatCalendarDate(date: string): string {
  const utcDate = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(utcDate.getTime())) return '—';
  return utcDate.toLocaleDateString('en-US', { timeZone: 'UTC' });
}
