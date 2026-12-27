import 'server-only';

import type { QueryScope } from '@/lib/types';

/**
 * Build a scope WHERE-clause fragment starting at the given parameter index.
 * Returns both the SQL snippet ("user_id = $N") and the params array that
 * populates it, so the caller can append further params without shifting indexes.
 */
export function scopeWhereClause(
  scope: QueryScope,
  startIdx: number,
  columnPrefix = ''
): { sql: string; params: unknown[] } {
  const prefix = columnPrefix ? `${columnPrefix}.` : '';
  if (scope.type === 'user') {
    return {
      sql: `${prefix}user_id = $${startIdx}`,
      params: [scope.userId],
    };
  }
  return {
    sql: `${prefix}organization_id = $${startIdx}`,
    params: [scope.organizationId],
  };
}
