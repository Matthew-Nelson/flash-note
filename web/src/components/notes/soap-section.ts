/**
 * Layout shared by the draft, its loading placeholder and the saved note, so that the
 * same note looks the same in each. From `xl`, the label sits in a gutter beside the text.
 */
export const SOAP_DOCUMENT = 'card overflow-visible divide-y divide-fn-border';
export const SOAP_SECTION =
  'relative border-l-[3px] border-fn-primary print:border-l-0 xl:grid xl:grid-cols-[8rem_minmax(0,1fr)] xl:gap-4 xl:p-3';
export const SOAP_GUTTER =
  'flex items-center justify-between gap-x-2 min-h-[calc(var(--fn-control-h-sm)+0.25rem)] px-3 pt-1 print:min-h-0 print:px-0 print:pt-3 xl:min-h-0 xl:flex-col xl:items-start xl:justify-start xl:gap-1 xl:p-0 xl:pt-[5px]';
export const SOAP_BODY = 'min-w-0 max-w-[45rem] px-3 pb-3 print:max-w-none print:px-0 xl:p-0';
export const SOAP_LABEL = 'label-caps text-fn-text-primary';
