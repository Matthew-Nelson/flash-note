import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { toStorableText } from './storable-text';

describe('toStorableText', () => {
  // Firefox before 119 doesn't have this method, and the note form cleans its
  // text on every render.
  const original = Object.getOwnPropertyDescriptor(String.prototype, 'toWellFormed');
  beforeEach(() => {
    Reflect.deleteProperty(String.prototype, 'toWellFormed');
  });
  afterEach(() => {
    if (original) Object.defineProperty(String.prototype, 'toWellFormed', original);
  });

  it.each([
    ['removes NUL characters', '95\0 degrees', '95 degrees'],
    ['replaces an unpaired high surrogate', 'a\ud83db', 'a\ufffdb'],
    ['replaces an unpaired low surrogate', 'a\ude00b', 'a\ufffdb'],
    ['replaces a reversed pair', '\ude00\ud83d', '\ufffd\ufffd'],
    ['pairs up surrogates that a NUL kept apart', '\ud83d\0\ude00', '😀'],
    ['keeps valid text', '95° – pain ≤ 3/10 😀\r\n\t', '95° – pain ≤ 3/10 😀\r\n\t'],
  ])('%s', (_name, text, expected) => {
    expect(toStorableText(text)).toBe(expected);
  });
});
