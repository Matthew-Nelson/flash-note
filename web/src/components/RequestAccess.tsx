import { REQUEST_ACCESS_HREF, SUPPORT_EMAIL } from '@/lib/pilot';

export function RequestAccess() {
  return (
    <p className="text-sm text-fn-text-secondary">
      No invite yet?{' '}
      <a href={REQUEST_ACCESS_HREF} className="link underline">
        Request access
      </a>
      , or email {SUPPORT_EMAIL} and tell us who you are and what you&apos;d like to try. Please
      don&apos;t include patient information.
    </p>
  );
}
