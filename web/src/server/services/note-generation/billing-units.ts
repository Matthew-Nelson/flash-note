import 'server-only';

import type { BillingSummary } from '@/server/services/llm/schemas';

/** The 15-minute codes the system prompt lists. The model has invented others. */
const TIMED_CODES = new Set(['97110', '97112', '97116', '97140', '97530', '97535', '97542', '97035']);

/**
 * Recount billable units from the recorded minutes.
 *
 * The model reads codes and minutes well but splits units wrongly when the
 * total supports fewer units than there are services. The method is CMS Claims
 * Processing Manual ch. 5 §20.2: total timed minutes set the total units, each
 * service gets one per full 15 minutes, and what is left goes to the services
 * with the most minutes remaining.
 */
export function countBillingUnits(
  billing: BillingSummary | undefined,
): { billing: BillingSummary | undefined; alerts: string[] } {
  if (!billing) return { billing: undefined, alerts: [] };

  const services = new Map<string, { description: string; minutes: number }>();
  for (const { cptCode, description, minutes } of billing.charges ?? []) {
    if (!TIMED_CODES.has(cptCode)) continue;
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
  const suggestedCodes = (billing.suggestedCodes ?? []).filter((c) => TIMED_CODES.has(c.cptCode));
  const suggestedModifiers = billing.suggestedModifiers ?? [];

  const result: BillingSummary = {
    ...(charges.length > 0 && { charges }),
    ...(counted.length > 0 && { totalTimedMinutes, totalUnits }),
    ...(suggestedCodes.length > 0 && { suggestedCodes }),
    ...(suggestedModifiers.length > 0 && { suggestedModifiers }),
  };

  return {
    billing: Object.keys(result).length > 0 ? result : undefined,
    alerts: unbilled.map(
      (c) =>
        `${c.description} (${c.minutes} min) has no billable unit: ${totalTimedMinutes} total timed minutes support ${totalUnits} ${totalUnits === 1 ? 'unit' : 'units'}.`,
    ),
  };
}
