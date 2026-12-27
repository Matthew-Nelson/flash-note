import 'server-only';

import pino, { type LoggerOptions } from 'pino';
import { createGcpLoggingPinoConfig } from '@google-cloud/pino-logging-gcp-config';

import { redactErrorMessage, safeStack, serializeError } from './error-redaction';

/**
 * PHI field paths for Pino redaction.
 *
 * Defense-in-depth: The primary defense is never passing PHI to the logger.
 * This redaction catches accidental PHI leakage at the logging layer.
 * Pino uses fast-redact (~2% overhead) for path-based censoring.
 */
export const PHI_REDACT_PATHS = [
  // Phase 2 paths (02-01) — MUST remain for regression compatibility
  'patient',
  'patientName',
  'patientData',
  'patientContext',
  'diagnosis',
  'treatment',
  'noteContent',
  'soapNote',
  'quickNotes',
  'shorthand',
  'dateOfBirth',
  'medicalRecordNumber',
  'req.body',
  'res.body',
  // Phase 4 (04-01) — new PHI fields introduced by patients + clinical_notes schema.
  // Append-only (Pino fast-redact evaluates all paths; adding does not break existing).
  'firstName',
  'lastName',
  'phone',
  'context',
  'content',
  '*.firstName',
  '*.lastName',
  '*.dateOfBirth',
  '*.phone',
  '*.context',
  '*.patientContext',
  '*.quickNotes',
  '*.content',
  // Free-text search terms are matched against note content and patient names,
  // so a term is PHI by construction. Never log one — this is the backstop.
  'search',
  '*.search',
  'query',
  '*.query',
];

// Read NODE_ENV directly -- not from config.ts to avoid circular dependency.
// config.ts runs console.error + process.exit on validation failure (before
// the logger is available), and importing config.ts from here would create
// a circular init path. See Research Pitfall 1.
const isProduction = process.env.NODE_ENV === 'production';

const redactConfig = {
  paths: PHI_REDACT_PATHS,
  censor: '[PHI_REDACTED]',
};

const errorRedaction = {
  serializers: { err: serializeError },
  hooks: { logMethod: redactErrorMessage },
};

/**
 * The GCP config copies err.stack to stack_trace in its own log formatter, before
 * serializers run and under a key they don't cover, so clean that copy after it.
 */
function withSafeStackTrace(options: LoggerOptions): LoggerOptions {
  const formatEntry = options.formatters?.log;
  return {
    ...options,
    formatters: {
      ...options.formatters,
      log: (input) => {
        const entry = formatEntry ? formatEntry(input) : input;
        if (entry.err instanceof Error) entry.stack_trace = safeStack(entry.err);
        return entry;
      },
    },
  };
}

/**
 * Pino logger singleton.
 *
 * Production: GCP Cloud Logging JSON format via @google-cloud/pino-logging-gcp-config.
 *   - Severity mapping (Pino levels -> GCP severity)
 *   - Automatic stack_trace extraction for Cloud Error Reporting
 *   - Sequential insertId for log ordering
 *   - serviceContext for Error Reporting grouping
 *
 * Development/Test: pino-pretty for human-readable output.
 */
export const logger = isProduction
  ? pino(
      withSafeStackTrace(
        createGcpLoggingPinoConfig(
          {
            serviceContext: {
              service: 'flashnote-web',
              version: process.env.DEPLOY_VERSION || 'unknown',
            },
          },
          {
            level: process.env.LOG_LEVEL || 'info',
            base: undefined, // Remove pid/hostname -- Cloud Run metadata provides these
            redact: redactConfig,
            ...errorRedaction,
          }
        )
      )
    )
  : pino({
      level: process.env.LOG_LEVEL || 'debug',
      redact: redactConfig,
      ...errorRedaction,
      // pino-pretty transport is only used in dev/test.
      // In test environment, skip the transport to avoid worker thread overhead
      // and write raw JSON (tests that verify logging mock the logger anyway).
      ...(process.env.NODE_ENV !== 'test'
        ? {
            transport: {
              target: 'pino-pretty',
              options: {
                colorize: true,
                ignore: 'pid,hostname',
                translateTime: 'HH:MM:ss.l',
                // Sync mode bypasses pino-pretty's worker thread, which Turbopack
                // does not relay to the dev terminal (vercel/next.js #84766).
                // Only used in dev -- production uses GCP JSON (no pino-pretty).
                sync: true,
              },
            },
          }
        : {}),
    });
