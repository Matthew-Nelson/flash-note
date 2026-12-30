/* eslint-disable no-console -- operator-facing CLI */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [project, account] = process.argv.slice(2);

const FICTIONAL_NOTES =
  'L shoulder pain 3/10, was 6/10. AROM flex 140. Manual therapy 15 min, ther ex 20 min: ' +
  'scap rows 3x12. Tolerated well. Plan 2x/wk.';

const SPOKEN = 'Left knee flexion ninety five degrees. Quad strength four minus out of five. No swelling.';

/** Speech in the format older versions of Safari record, made with tools that come with macOS. */
function speak(text: string): Uint8Array {
  const folder = mkdtempSync(join(tmpdir(), 'check-ai-'));
  try {
    const [speech, audio] = [join(folder, 'speech.aiff'), join(folder, 'speech.mp4')];
    execFileSync('say', ['-o', speech, text]);
    execFileSync('afconvert', ['-f', 'mp4f', '-d', 'aac', speech, audio]);
    return readFileSync(audio);
  } finally {
    rmSync(folder, { recursive: true });
  }
}

/**
 * Sends the app's real prompt, schema and settings, then a few seconds of speech, to the
 * pilot's Vertex AI endpoint. Mocked tests cannot tell when Vertex rejects the request shape.
 */
async function main() {
  if (!project) {
    console.error('Usage: check-ai <gcp-project> [gcloud-account]');
    process.exitCode = 1;
    return;
  }

  // Match .github/workflows/deploy-pilot.yml, which leaves the model settings at their defaults.
  for (const name of ['GEMINI_MODEL', 'GEMINI_MAX_TOKENS', 'GEMINI_TIMEOUT_MS', 'GEMINI_THINKING_LEVEL']) {
    delete process.env[name];
  }
  Object.assign(process.env, {
    LLM_PROVIDER: 'gemini',
    USE_MOCK_AI: 'false',
    PILOT_MODE: 'false',
    GEMINI_USE_ADC: 'true',
    GEMINI_API_URL: `https://aiplatform.us.rep.googleapis.com/v1/projects/${project}/locations/us/publishers/google`,
  });

  const token = execFileSync(
    'gcloud',
    ['auth', 'print-access-token', ...(account ? ['--account', account] : [])],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] },
  ).trim();

  // Cloud Run gets its token from a metadata server that only exists there.
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, init) =>
    typeof input === 'string' && input.startsWith('http://metadata.google.internal/')
      ? Promise.resolve(Response.json({ access_token: token, expires_in: 3600 }))
      : realFetch(input, init);

  const { db } = await import('../src/server/db');
  try {
    const { findBuiltinTemplates } = await import('../src/server/dal/note-templates');
    const { generateNote } = await import('../src/server/services/note-generation');
    const [template] = await findBuiltinTemplates();
    if (!template) throw new Error('No built-in template. Run pnpm db:migrate first.');

    const note = await generateNote({
      template,
      noteType: 'daily_note',
      quickNotes: FICTIONAL_NOTES,
      patientContext: null,
    });
    for (const { title, content } of note.content) console.log(`${title}:\n${content}\n`);
    console.log(note.metadata);

    const empty = note.content.filter(({ content }) => !content.trim()).map(({ title }) => title);
    if (empty.length > 0) throw new Error(`Empty sections: ${empty.join(', ')}`);

    if (process.platform === 'darwin') {
      const { transcribe } = await import('../src/server/services/transcription');
      const { text, usage } = await transcribe(speak(SPOKEN), 'audio/mp4');
      console.log(`\nDictation: ${text}\n`, usage);
      const missing = [/left knee/i, /\b95\b/, /\b4- ?(\/|out of) ?5\b/, /no swelling/i].filter((fact) => !fact.test(text));
      if (missing.length > 0) throw new Error(`Dictation is missing: ${missing.join(', ')}`);
    } else {
      console.log('Dictation was not checked: that needs the speech tools in macOS.');
    }
    console.log('AI check passed.');
  } finally {
    await db.end();
  }
}

void main().catch((error: unknown) => {
  console.error('AI check failed:', error instanceof Error ? error.message : 'unknown error');
  process.exitCode = 1;
});
