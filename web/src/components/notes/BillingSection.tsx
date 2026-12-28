import type { GenerateNoteResponse } from '@/actions/notes';
import { FullCopyButton } from './CopyButtons';

type BillingData = NonNullable<GenerateNoteResponse['billing']>;
type BillingCharge = NonNullable<BillingData['charges']>[number];
type BillingSuggestedCode = NonNullable<BillingData['suggestedCodes']>[number];

export function hasBillingContent(billing: BillingData): boolean {
  return !!(billing.charges?.length || billing.suggestedCodes?.length || billing.suggestedModifiers?.length);
}

function buildBillingText({ charges = [], suggestedCodes = [], suggestedModifiers = [] }: BillingData): string {
  return [
    ...charges.map(
      (c) => `${c.cptCode} ${c.description}, ${c.minutes} min, ${c.units} ${c.units === 1 ? 'unit' : 'units'}`,
    ),
    ...suggestedCodes.map((c) => `${c.cptCode} ${c.description}`),
    ...suggestedModifiers.map((modifier) => `Modifier: ${modifier}`),
  ].join('\n');
}

export function BillingSection({ billing }: { billing: BillingData }) {
  const hasCharges = billing.charges && billing.charges.length > 0;
  const hasSuggestedCodes = billing.suggestedCodes && billing.suggestedCodes.length > 0;
  const hasModifiers = billing.suggestedModifiers && billing.suggestedModifiers.length > 0;

  if (!hasBillingContent(billing)) return null;

  return (
    <div className="card p-4">
      <h3 className="text-fn-sm font-semibold text-fn-text-primary uppercase tracking-wide mb-3">
        Billing Reference
      </h3>

      {hasCharges && (
        <div className="mb-4">
          <p className="text-fn-2xs text-fn-text-secondary mb-2">Timed charges (explicit minutes provided):</p>
          <div className="overflow-x-auto">
            <table className="w-full text-fn-sm">
              <thead>
                <tr className="border-b border-fn-border">
                  <th className="text-left py-1.5 pr-3 text-fn-2xs font-medium text-fn-text-secondary">CPT</th>
                  <th className="text-left py-1.5 pr-3 text-fn-2xs font-medium text-fn-text-secondary">Description</th>
                  <th className="text-right py-1.5 pr-3 text-fn-2xs font-medium text-fn-text-secondary">Min</th>
                  <th className="text-right py-1.5 text-fn-2xs font-medium text-fn-text-secondary">Units</th>
                </tr>
              </thead>
              <tbody>
                {billing.charges!.map((charge: BillingCharge, i: number) => (
                  <tr key={i} className="border-b border-fn-border/50">
                    <td className="py-1.5 pr-3 font-mono text-fn-2xs">{charge.cptCode}</td>
                    <td className="py-1.5 pr-3 text-fn-text-secondary text-fn-2xs">{charge.description}</td>
                    <td className="py-1.5 pr-3 text-right text-fn-2xs">{charge.minutes}</td>
                    <td className="py-1.5 text-right text-fn-2xs font-medium">{charge.units}</td>
                  </tr>
                ))}
              </tbody>
              {(billing.totalTimedMinutes !== undefined || billing.totalUnits !== undefined) && (
                <tfoot>
                  <tr>
                    <td colSpan={2} className="pt-1.5 text-fn-2xs text-fn-text-secondary">Total</td>
                    <td className="pt-1.5 text-right text-fn-2xs font-medium">
                      {billing.totalTimedMinutes ?? '—'}
                    </td>
                    <td className="pt-1.5 text-right text-fn-2xs font-medium">
                      {billing.totalUnits ?? '—'}
                    </td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
      )}

      {hasSuggestedCodes && (
        <div className="mb-3">
          <p className="text-fn-2xs text-fn-text-secondary mb-2">Suggested codes (no times provided):</p>
          <div className="flex flex-wrap gap-2">
            {billing.suggestedCodes!.map((code: BillingSuggestedCode, i: number) => (
              <span key={i} className="inline-flex items-center gap-1.5 px-2 py-1 bg-fn-bg-secondary rounded text-fn-2xs border border-fn-border">
                <span className="font-mono font-medium">{code.cptCode}</span>
                <span className="text-fn-text-secondary">{code.description}</span>
              </span>
            ))}
          </div>
        </div>
      )}

      {hasModifiers && (
        <div>
          <p className="text-fn-2xs text-fn-text-secondary mb-1.5">Suggested modifiers:</p>
          <div className="flex flex-wrap gap-1.5">
            {billing.suggestedModifiers!.map((mod: string, i: number) => (
              <span key={i} className="font-mono text-fn-2xs px-2 py-0.5 bg-fn-bg-secondary rounded border border-fn-border">
                {mod}
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="mt-3 print:hidden">
        <FullCopyButton text={buildBillingText(billing)} label="Copy billing codes" visibleText="Copy billing codes" />
      </div>
    </div>
  );
}
