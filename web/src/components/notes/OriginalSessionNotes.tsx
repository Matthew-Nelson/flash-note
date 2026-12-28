import { SourceDisclosure, type SourceDisclosureProps } from './SourceDisclosure';

type OriginalSessionNotesProps = Pick<SourceDisclosureProps, 'hint' | 'open' | 'onOpenChange'> & { shorthand: string };

/** The clinician's shorthand, shown while a note is generated and reviewed, and on the saved note. */
export function OriginalSessionNotes({ shorthand, ...panel }: OriginalSessionNotesProps) {
  return <SourceDisclosure title="Original session notes" text={shorthand} {...panel} />;
}
