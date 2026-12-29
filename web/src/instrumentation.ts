import { type Instrumentation } from 'next';

import { RECORD_VIEW_LIMIT_DIGEST } from '@/lib/record-view-limit';

export const onRequestError: Instrumentation.onRequestError = async (
  err,
  request,
  context
) => {
  // Dynamic import to avoid loading Pino during build
  const { logger } = await import('@/server/lib/logger');

  const message = err instanceof Error ? err.message : String(err);

  // A user reaching a limit is expected, not a fault
  const limited = err instanceof Error && 'digest' in err && err.digest === RECORD_VIEW_LIMIT_DIGEST;

  logger[limited ? 'warn' : 'error'](
    {
      err,
      source: 'next_server',
      errorType: context.routeType,
      routePath: context.routePath,
      method: request.method,
      // request.path includes the query string, which can hold user data, such
      // as a patient's name in an old search link.
      url: request.path.split('?')[0],
    },
    `[${context.routeType}] ${message}`
  );
};
