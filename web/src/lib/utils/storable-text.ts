/**
 * Remove what PostgreSQL text cannot hold: NUL characters, and unpaired
 * surrogates, which become U+FFFD. Text is compared with its fingerprint
 * exactly, so it has to be cleaned before it is shown or fingerprinted.
 */
export function toStorableText(text: string): string {
  return text.replaceAll('\0', '').replace(/\p{Surrogate}/gu, '\ufffd');
}
