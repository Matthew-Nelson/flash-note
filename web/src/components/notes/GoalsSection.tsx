import type { GenerateNoteResponse } from '@/actions/notes';

type GoalsData = NonNullable<GenerateNoteResponse['goals']>;
type GoalItem = NonNullable<GoalsData['shortTerm']>[number];

function GoalStatusBadge({ status }: { status: GoalItem['status'] }) {
  const styles: Record<GoalItem['status'], string> = {
    not_started: 'bg-fn-bg-secondary text-fn-text-secondary',
    progressing: 'bg-fn-info-light text-fn-info-dark',
    met: 'bg-fn-success-light text-fn-success-dark',
    not_met: 'bg-fn-warning-light text-fn-warning-dark',
    discontinued: 'bg-fn-error-light text-fn-error-dark',
  };
  const labels: Record<GoalItem['status'], string> = {
    not_started: 'Not Started',
    progressing: 'Progressing',
    met: 'Met',
    not_met: 'Not Met',
    discontinued: 'Discontinued',
  };
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded text-fn-2xs font-medium ${styles[status]}`}>
      {labels[status]}
    </span>
  );
}

export function hasGoalsContent(goals: GoalsData): boolean {
  return !!(goals.shortTerm?.length || goals.longTerm?.length);
}

export function GoalsSection({ goals }: { goals: GoalsData }) {
  const hasShortTerm = goals.shortTerm && goals.shortTerm.length > 0;
  const hasLongTerm = goals.longTerm && goals.longTerm.length > 0;

  if (!hasGoalsContent(goals)) return null;

  function renderGoals(items: GoalItem[]) {
    return (
      <ul className="space-y-2">
        {items.map((goal, i) => (
          <li key={i} className="flex items-start gap-2">
            <GoalStatusBadge status={goal.status} />
            <div className="flex-1 min-w-0">
              <span className="text-fn-sm text-fn-text-secondary">{goal.description}</span>
              {goal.percentComplete !== undefined && (
                <span className="ml-2 text-fn-2xs text-fn-text-secondary">({goal.percentComplete}%)</span>
              )}
            </div>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <div className="card p-4">
      <h3 className="text-fn-sm font-semibold text-fn-text-primary uppercase tracking-wide mb-3">
        Goals
      </h3>
      {hasShortTerm && (
        <div className="mb-4">
          <p className="text-fn-2xs font-medium text-fn-text-secondary mb-2">Short-Term:</p>
          {renderGoals(goals.shortTerm!)}
        </div>
      )}
      {hasLongTerm && (
        <div>
          <p className="text-fn-2xs font-medium text-fn-text-secondary mb-2">Long-Term:</p>
          {renderGoals(goals.longTerm!)}
        </div>
      )}
    </div>
  );
}
