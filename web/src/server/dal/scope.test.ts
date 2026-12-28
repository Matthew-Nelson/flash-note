import { describe, expect, it } from 'vitest';
import { scopeWhereClause } from './scope';

describe('scopeWhereClause', () => {
  it.each([
    [{ type: 'user', userId: 'u1' }, 1, undefined, 'user_id = $1', ['u1']],
    [{ type: 'user', userId: 'u1' }, 2, 'cn', 'cn.user_id = $2', ['u1']],
    [{ type: 'organization', organizationId: 'o1' }, 1, undefined, 'organization_id = $1', ['o1']],
    [{ type: 'organization', organizationId: 'o1' }, 3, 'cn', 'cn.organization_id = $3', ['o1']],
  ] as const)('filters %o from parameter %i with prefix %s', (scope, startIdx, prefix, sql, params) => {
    expect(scopeWhereClause(scope, startIdx, prefix)).toEqual({ sql, params });
  });

  it('never puts the id in the SQL text', () => {
    const { sql, params } = scopeWhereClause({ type: 'user', userId: "x' OR '1'='1" }, 1);
    expect(sql).toBe('user_id = $1');
    expect(params).toEqual(["x' OR '1'='1"]);
  });
});
