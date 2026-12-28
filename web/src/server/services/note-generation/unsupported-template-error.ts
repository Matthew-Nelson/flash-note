import 'server-only';

/**
 * The template has a section the generator has no output for. The message holds
 * no section title, because titles are user text and this error is logged.
 */
export class UnsupportedTemplateError extends Error {
  constructor() {
    super('Template has a section the generator cannot fill');
    this.name = 'UnsupportedTemplateError';
  }
}
