import { z } from 'zod';

import type { GuardError, PilotGenerationError } from '@/lib/types/actions';

/** What the recorder and `POST /api/transcriptions` agree on. */

export const TRANSCRIPTIONS_URL = '/api/transcriptions';

/**
 * The ID of the user who started the recording. The server refuses it when someone
 * else has signed in since. It also stops another site from sending a request, because
 * a page can't add a header to one without permission, which no route here gives.
 */
export const RECORDING_USER_HEADER = 'x-flashnote-recording-user';

/** In order of preference. Safari before 18.4 records only MP4. */
export const AUDIO_TYPES = ['audio/webm', 'audio/mp4'] as const;
export type AudioType = (typeof AUDIO_TYPES)[number];

/**
 * Several times what a file should need. A browser may ignore the bitrate we ask for,
 * and a hidden tab can be late to end a file.
 */
export const MAX_AUDIO_BYTES = 4 * 1024 * 1024;

export type TranscriptionError =
  | GuardError
  | Exclude<PilotGenerationError, 'pilot_generation_limit'>
  | 'subscription_required'
  | 'trial_expired'
  | 'clinic_subscription_expired'
  | 'validation_error'
  | 'recording_user_changed'
  | 'transcription_unavailable'
  | 'internal_error';

export const transcriptionResponseSchema = z.object({ text: z.string() });
export const transcriptionErrorSchema = z.object({ error: z.string() });
