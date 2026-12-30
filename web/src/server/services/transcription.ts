import 'server-only';

import { MAX_AUDIO_BYTES, type AudioType } from '@/lib/audio/transcription-api';
import { toStorableText } from '@/lib/utils/storable-text';
import { config } from '@/server/db/config';

/**
 * Whether dictation can be offered. No transcription provider is connected yet, so it
 * works only with mock AI, which production refuses to start with.
 */
export function isTranscriptionAvailable(): boolean {
  return config.USE_MOCK_AI;
}

/** Nobody should mistake this for what they said. */
const MOCK_TEXT = '[Mock transcription, not your words] R knee flexion 95 deg, pain 4/10, no swelling.';

/** Turn one audio file into text. Neither is stored or logged. */
export function transcribe(_audio: Uint8Array, _type: AudioType): Promise<string> {
  if (!isTranscriptionAvailable()) throw new Error('No transcription provider is configured');
  return Promise.resolve(toStorableText(MOCK_TEXT));
}

/** Read an upload, or null if it is larger than allowed. The declared length can't be trusted. */
export async function readAudio(body: ReadableStream<Uint8Array> | null): Promise<Uint8Array | null> {
  if (!body) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    size += value.byteLength;
    if (size > MAX_AUDIO_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
}

const startsWith = (bytes: Uint8Array, offset: number, expected: number[]) =>
  expected.every((byte, index) => bytes[offset + index] === byte);

/** Whether the bytes begin the way the declared type does. */
export function matchesAudioType(bytes: Uint8Array, type: AudioType): boolean {
  return type === 'audio/webm'
    ? startsWith(bytes, 0, [0x1a, 0x45, 0xdf, 0xa3]) // EBML
    : startsWith(bytes, 4, [0x66, 0x74, 0x79, 0x70]); // "ftyp"
}
