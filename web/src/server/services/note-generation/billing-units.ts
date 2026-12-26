import 'server-only';

import type { BillingSummary } from '@/server/services/llm/schemas';
import { extractAllNumbers } from './hallucination-detector';

/** The 15-minute codes the system prompt lists. The model has invented others. */
const TIMED_CODES = new Set(['97110', '97112', '97116', '97140', '97530', '97535', '97542', '97035']);

/** Eight hours: more than one visit's timed treatment. Bounds the sums below. */
const MAX_SUMMED_MINUTES = 480;

/**
 * Every total the therapist's recorded times can add up to ("STM 10 min, jt
 * mobs 5 min" gives 5, 10 and 15). Without a cap, notes at the length limit
 * have hundreds of thousands of totals and block the server for seconds.
 */
function sumRecordedMinutes(quickNotes: string): Set<number> {
  const sums = new Set([0]);
  for (const [, stated] of quickNotes.matchAll(/(\d{1,3})\s*min/gi)) {
    for (const sum of [...sums]) {
      const total = sum + Number(stated);
      if (total <= MAX_SUMMED_MINUTES) sums.add(total);
    }
  }
  return sums;
}

/**
 * Recount billable units from the recorded minutes.
 *
 * The model reads codes and minutes well but splits units wrongly when the
 * total supports fewer units than there are services. The method is CMS Claims
 * Processing Manual ch. 5 §20.2: total timed minutes set the total units, each
 * service gets one per full 15 minutes, and what is left goes to the services
 * with the most minutes remaining.
 *
 * A charge whose minutes are not in the notes becomes a suggested code.
 */
export function countBillingUnits(
  billing: BillingSummary | undefined,
  quickNotes: string,
): { billing: BillingSummary | undefined; alerts: string[] } {
  if (!billing) return { billing: undefined, alerts: [] };

  const suggested = [...(billing.suggestedCodes ?? [])];
  const alerts: string[] = [];
  // Minutes count as recorded if the number is in the notes, at any size, or is
  // a sum. Built once per note: the schema does not limit the number of charges.
  const statedNumbers = extractAllNumbers(quickNotes);
  const recordedSums = sumRecordedMinutes(quickNotes);
  const services = new Map<string, { description: string; minutes: number }>();
  for (const { cptCode, description, minutes } of billing.charges ?? []) {
    if (!TIMED_CODES.has(cptCode)) continue;
    if (!statedNumbers.has(String(minutes)) && !recordedSums.has(minutes)) {
      if (!suggested.some((c) => c.cptCode === cptCode)) suggested.push({ cptCode, description });
      alerts.push(`Minutes for ${description} could not be matched to your notes. Add them if you want to bill for it.`);
      continue;
    }
    const earlier = services.get(cptCode);
    services.set(cptCode, {
      description: earlier?.description ?? description,
      minutes: (earlier?.minutes ?? 0) + minutes,
    });
  }

  const counted = [...services].map(([cptCode, service]) => ({
    cptCode,
    ...service,
    units: Math.floor(service.minutes / 15),
  }));
  const totalTimedMinutes = counted.reduce((sum, c) => sum + c.minutes, 0);
  const totalUnits = Math.floor((totalTimedMinutes + 7) / 15);
  const remaining = totalUnits - counted.reduce((sum, c) => sum + c.units, 0);
  const byMinutesLeft = [...counted].sort((a, b) => (b.minutes % 15) - (a.minutes % 15));
  for (const service of byMinutesLeft.slice(0, remaining)) service.units += 1;

  const charges = counted.filter((c) => c.units > 0);
  const unbilled = counted.filter((c) => c.units === 0);
  const suggestedCodes = suggested.filter((c) => TIMED_CODES.has(c.cptCode));
  const suggestedModifiers = billing.suggestedModifiers ?? [];

  const result: BillingSummary = {
    ...(charges.length > 0 && { charges }),
    ...(counted.length > 0 && { totalTimedMinutes, totalUnits }),
    ...(suggestedCodes.length > 0 && { suggestedCodes }),
    ...(suggestedModifiers.length > 0 && { suggestedModifiers }),
  };

  return {
    billing: Object.keys(result).length > 0 ? result : undefined,
    alerts: [...alerts, ...unbilled.map(
      (c) =>
        `${c.description} (${c.minutes} min) has no billable unit: ${totalTimedMinutes} total timed minutes support ${totalUnits} ${totalUnits === 1 ? 'unit' : 'units'}.`,
    )],
  };
}
