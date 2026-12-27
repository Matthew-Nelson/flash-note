import { describe, it, expect } from 'vitest';
import {
  MAX_SEARCH_LENGTH,
  listPageParamsSchema,
  listSearchSchema,
  singleParam,
} from './list-params';
import { noteListSearchSchema, notesListParamsSchema } from './notes';
import { z } from 'zod';

describe('singleParam', () => {
  it('passes a plain string through', () => {
    expect(singleParam(z.string()).parse('knee')).toBe('knee');
  });

  it('collapses a repeated param to its first occurrence', () => {
    expect(singleParam(z.string()).parse(['a', 'b'])).toBe('a');
  });

  it('leaves undefined alone for optional fields', () => {
    expect(singleParam(z.string()).optional().parse(undefined)).toBeUndefined();
  });
});

describe('listPageParamsSchema', () => {
  it('defaults to page 1', () => {
    expect(listPageParamsSchema.parse({})).toEqual({ page: 1 });
  });

  // Search terms used to be in ?q=; an old link must not carry one into the page.
  it('drops a q param', () => {
    expect(listPageParamsSchema.parse({ q: 'Jane', page: '2' })).toEqual({ page: 2 });
  });

  it('does not throw on a repeated page param', () => {
    expect(listPageParamsSchema.parse({ page: ['2', '5'] }).page).toBe(2);
  });

  it('falls back to page 1 for junk, zero, and negative pages', () => {
    expect(listPageParamsSchema.parse({ page: 'abc' }).page).toBe(1);
    expect(listPageParamsSchema.parse({ page: '0' }).page).toBe(1);
    expect(listPageParamsSchema.parse({ page: '-3' }).page).toBe(1);
  });

  it('coerces a numeric page string', () => {
    expect(listPageParamsSchema.parse({ page: '4' }).page).toBe(4);
  });
});

describe('listSearchSchema', () => {
  it('trims the term and coerces the page', () => {
    expect(listSearchSchema.parse({ query: '  knee  ', page: '2' })).toEqual({ query: 'knee', page: 2 });
  });

  it('accepts a term at the SQL bound', () => {
    expect(listSearchSchema.safeParse({ query: 'x'.repeat(MAX_SEARCH_LENGTH), page: '1' }).success).toBe(true);
  });

  it.each([
    ['a blank term', { query: '   ', page: '1' }],
    ['an over-long term', { query: 'x'.repeat(MAX_SEARCH_LENGTH + 1), page: '1' }],
    ['a missing term', { page: '1' }],
    ['a missing page', { query: 'knee' }],
    ['page zero', { query: 'knee', page: '0' }],
    ['a fractional page', { query: 'knee', page: '1.5' }],
  ])('rejects %s', (_name, input) => {
    expect(listSearchSchema.safeParse(input).success).toBe(false);
  });
});

describe('notesListParamsSchema', () => {
  it('accepts the full filter set', () => {
    expect(
      notesListParamsSchema.parse({
        page: '2',
        noteType: 'initial_eval',
        patientId: '00000000-0000-0000-0000-0000000abcde',
      }),
    ).toEqual({
      page: 2,
      noteType: 'initial_eval',
      patientId: '00000000-0000-0000-0000-0000000abcde',
    });
  });

  it('drops an unknown noteType instead of throwing', () => {
    expect(notesListParamsSchema.parse({ noteType: 'not_a_type' }).noteType)
      .toBeUndefined();
  });

  it('drops a non-UUID patientId instead of throwing', () => {
    expect(notesListParamsSchema.parse({ patientId: 'nope' }).patientId)
      .toBeUndefined();
  });

  it('survives every param arriving as an array', () => {
    expect(
      notesListParamsSchema.parse({
        page: ['3'],
        noteType: ['discharge'],
        patientId: ['00000000-0000-0000-0000-0000000abcde'],
      }),
    ).toEqual({
      page: 3,
      noteType: 'discharge',
      patientId: '00000000-0000-0000-0000-0000000abcde',
    });
  });
});

describe('noteListSearchSchema', () => {
  const search = { query: 'knee', page: '1' };

  it('accepts the page filters, including the non-RFC seeded id shape', () => {
    const filters = { noteType: 'initial_eval', patientId: '00000000-0000-0000-0000-0000000abcde' };
    expect(noteListSearchSchema.parse({ ...search, ...filters })).toEqual({ query: 'knee', page: 1, ...filters });
  });

  // Dropping a bad filter would widen the search beyond the list on screen.
  it.each([{ noteType: 'not_a_type' }, { patientId: 'nope' }])('rejects %o instead of dropping it', (filter) => {
    expect(noteListSearchSchema.safeParse({ ...search, ...filter }).success).toBe(false);
  });
});
