/**
 * Client-Side Instrumentation
 *
 * Initializes client-side error telemetry. Runs before React hydration
 * to capture errors that occur during the hydration process itself.
 *
 * Replaces the previous Sentry browser SDK initialization.
 */
import { config } from 'zod/v4/core';

import { initClientTelemetry } from '@/lib/telemetry';

// Zod tries `new Function` once to see whether it can compile schemas. Our
// content security policy blocks that, and the browser reports a violation even
// though Zod handles the failure. Set here because it must precede any schema.
config({ jitless: true });

initClientTelemetry();
