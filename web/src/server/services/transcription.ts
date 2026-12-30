import 'server-only';

import { MAX_AUDIO_BYTES, type AudioType } from '@/lib/audio/transcription-api';
import { toStorableText } from '@/lib/utils/storable-text';
import { isDictationEnabled } from '@/server/dal/pilot-generation';
import { config } from '@/server/db/config';
import { getConfiguredProvider, type LLMUsage } from '@/server/services/llm';

const MODEL = 'gemini-3.5-transcribe';

/**
 * Terms the model should expect. With a list it writes grades as "4-", which the review
 * screen's number check can read, instead of "four minus". Only names belong here: a
 * number, grade or everyday word could be written where something else was said.
 */
const VOCABULARY = [
  'Hawkins-Kennedy', 'Neer', 'Lachman', 'scapular', 'abduction', 'adduction', 'dorsiflexion',
  'plantarflexion', 'AROM', 'PROM', 'MMT', 'joint mobilizations', 'therapeutic exercise',
];

/** Far more than a file of about a minute needs. A longer answer is refused, not cut short. */
const MAX_OUTPUT_TOKENS = 8_192;

/** Less than the browser waits (`UPLOAD_TIMEOUT_MS`), so that it usually hears of a failure before it sends the file again. */
const TIMEOUT_MS = 45_000;

/** Whether dictation is offered: an operator's choice, except that mock AI always allows it. */
export async function isTranscriptionAvailable(): Promise<boolean> {
  return config.USE_MOCK_AI || isDictationEnabled();
}

/** Nobody should mistake this for what they said. */
const MOCK_TEXT = '[Mock transcription, not your words] R knee flexion 95 deg, pain 4/10, no swelling.';

/** Turn one audio file into text. Neither is stored or logged. */
export async function transcribe(audio: Uint8Array, type: AudioType): Promise<{ text: string; usage: LLMUsage }> {
  if (config.USE_MOCK_AI) {
    return { text: toStorableText(MOCK_TEXT), usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } };
  }
  const provider = getConfiguredProvider({
    provider: config.LLM_PROVIDER,
    geminiApiKey: config.GEMINI_API_KEY,
    geminiModel: config.GEMINI_MODEL,
    geminiApiUrl: config.GEMINI_API_URL,
    geminiUseADC: config.GEMINI_USE_ADC,
  });
  const { text, usage } = await provider.transcribe(audio, {
    model: MODEL, mimeType: type, vocabulary: VOCABULARY, maxTokens: MAX_OUTPUT_TOKENS, timeoutMs: TIMEOUT_MS,
  });
  return { text: toStorableText(text), usage };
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
