import 'server-only';

import type { BillingCharge, BillingSummary } from '@/server/services/llm/schemas';

/** The 15-minute codes the system prompt lists. The model has invented others. */
const TIMED_CODES = new Set(['97110', '97112', '97116', '97140', '97530', '97535', '97542', '97035']);

/** Eight hours: more than one visit's timed treatment. */
const MAX_SUMMED_MINUTES = 480;

/** Matching uses whole hundredths of a minute: in floating point, 12.4 + 2.6 is not exactly 15. */
const toHundredths = (minutes: number) => Math.round(minutes * 100);

/**
 * Bounds the search for sums, which is synchronous and grows exponentially with
 * the number of different times. Crafted notes stop here after about 0.1 seconds
 * on a laptop; random visits with 15 recorded times stay well below it.
 */
const MAX_SEARCH_WORK = 5_000_000;

/**
 * Find the charges the therapist's recorded times support, using each time once.
 *
 * A number counts as a time with or without "min" ("TE 12, NMR 14"). Once it is
 * written with "min", its bare copies do not count: in "TE 15 min: squats 3x15"
 * the second 15 is repetitions. The cost is that "TE 15 min, NMR 15" supports
 * one charge of 15, because billing less is the safer mistake.
 *
 * A time goes first to a charge for exactly that many minutes. That never costs
 * another charge its support: a sum that wanted the time can use whatever the
 * exact charge would have used instead. The other charges need a sum of times
 * written with "min" ("STM 10 min, jt mobs 5 min" supports 15). When charges
 * compete, the one the model listed first wins. If the search runs out of work,
 * the charges it has not reached are unsupported.
 */
function findSupportedCharges(charges: BillingCharge[], quickNotes: string): Set<BillingCharge> {
  const stated = [...quickNotes.matchAll(/(\d+(?:\.\d+)?)([\s-]*min)?/gi)]
    .map(([, number, unit]) => ({ time: toHundredths(Number(number)), hasUnit: Boolean(unit) }));
  const withUnit = new Set(stated.filter((s) => s.hasUnit).map((s) => s.time));
  const unused = new Map<number, number>();
  for (const { time, hasUnit } of stated) {
    if (time > 0 && hasUnit === withUnit.has(time)) unused.set(time, (unused.get(time) ?? 0) + 1);
  }

  const supported = new Set<BillingCharge>();
  for (const charge of charges) {
    const time = toHundredths(charge.minutes);
    const count = unused.get(time) ?? 0;
    if (count === 0) continue;
    unused.set(time, count - 1);
    supported.add(charge);
  }

  const summable = [...unused]
    .filter(([time, count]) => count > 0 && withUnit.has(time) && time <= toHundredths(MAX_SUMMED_MINUTES))
    .sort(([a], [b]) => b - a);
  const values = summable.map(([time]) => time);
  // Every distinct set of times the supported charges could leave unused, as a
  // count per value. Keeping them all means no charge fails because an earlier
  // one took the wrong times.
  let leftovers = [summable.map(([, count]) => count)];
  let work = 0;
  for (const charge of charges) {
    if (supported.has(charge) || charge.minutes <= 0 || charge.minutes > MAX_SUMMED_MINUTES) continue;
    if (work >= MAX_SEARCH_WORK) break;

    const next = new Map<string, number[]>();
    const spend = (left: number[], index: number, needed: number) => {
      if (work >= MAX_SEARCH_WORK) return;
      work += 1;
      if (needed === 0) {
        // Storing a result costs far more than taking a step.
        work += 20 + values.length;
        next.set(left.join(), [...left]);
        return;
      }
      if (index === values.length) return;
      const available = left[index];
      for (let used = Math.min(available, Math.floor(needed / values[index])); used >= 0; used--) {
        left[index] = available - used;
        spend(left, index + 1, needed - used * values[index]);
      }
      left[index] = available;
    };
    for (const left of leftovers) spend(left, 0, toHundredths(charge.minutes));

    if (next.size > 0) {
      supported.add(charge);
      leftovers = [...next.values()];
    }
  }
  return supported;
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
 * A charge the recorded times do not support becomes a suggested code.
 */
export function countBillingUnits(
  billing: BillingSummary | undefined,
  quickNotes: string,
): { billing: BillingSummary | undefined; alerts: string[] } {
  if (!billing) return { billing: undefined, alerts: [] };

  const alerts: string[] = [];
  const timed = (billing.charges ?? []).filter((c) => TIMED_CODES.has(c.cptCode));
  const supported = findSupportedCharges(timed, quickNotes);
  const services = new Map<string, { description: string; minutes: number }>();
  for (const charge of timed) {
    const { cptCode, description, minutes } = charge;
    if (!supported.has(charge)) {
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
  const suggestedCodes = (billing.suggestedCodes ?? []).filter((c) => TIMED_CODES.has(c.cptCode));
  for (const charge of timed) {
    if (supported.has(charge)) continue;
    const { cptCode, description } = charge;
    if (![...charges, ...suggestedCodes].some((c) => c.cptCode === cptCode)) suggestedCodes.push({ cptCode, description });
  }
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
