import 'server-only';

import { config, isProduction } from '@/server/db/config';
import {
  PilotGenerationControlMissing,
  PilotGenerationDenied,
  PilotReservationExpired,
  reservePilotAttempt,
} from '@/server/dal/pilot-generation';
import { logger } from '@/server/lib/logger';
import { getSystemPrompt } from '@/server/prompts/system';
import { assembleUserPrompt } from '@/server/prompts/assemble';
import { toStorableText } from '@/lib/utils/storable-text';
import { detectSuspiciousPatterns } from '@/server/lib/prompt-sanitization';
import { countBillingUnits } from './note-generation/billing-units';
import { UnsupportedTemplateError } from './note-generation/unsupported-template-error';
import { detectHallucinations } from './note-generation/hallucination-detector';
import {
  getConfiguredProvider,
  type LLMRequestConfig,
  type BillingSummary,
  type GoalsTracking,
} from '@/server/services/llm';
import type { HallucinationIssue, NoteSection, NoteTemplateWithSections, NoteType } from '@/lib/types';

/**
 * Security metadata for audit purposes (MEDIUM-005).
 * Tracks whether prompt injection patterns were detected in user input.
 */
export interface PromptSecurityMetadata {
  suspiciousPatternDetected: boolean;
  suspiciousPatternCount: number;
}

/**
 * Result from template-driven note generation (Plan 04-03).
 *
 * The Server Action strips sensitive fields before returning to the client.
 *
 * `content` is an ordered array of `NoteSection` — one entry per loaded
 * template section. Titles are snapshots so downstream consumers (note
 * detail page, copy buttons) are stable if a template rename happens later.
 */
export interface GeneratedNoteResult {
  content: NoteSection[];
  billing?: BillingSummary;
  goals?: GoalsTracking;
  alerts?: string[];
  uncertainAreas?: string[];
  hallucinationIssues: HallucinationIssue[];
  metadata: {
    model: string;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    generationTimeMs: number;
  };
  securityMetadata: PromptSecurityMetadata;
}

// SECURITY: Prevent mock AI from being used in production.
// This could result in fake clinical notes that could harm patients.
if (isProduction && config.USE_MOCK_AI) {
  throw new Error(
    'SECURITY ERROR: USE_MOCK_AI cannot be enabled in production. ' +
    'Mock responses could generate fake clinical notes that harm patients.'
  );
}

/**
 * Build provider-specific request config from environment.
 */
function getRequestConfig(): LLMRequestConfig {
  return {
    maxTokens: config.GEMINI_MAX_TOKENS,
    timeoutMs: config.GEMINI_TIMEOUT_MS,
    thinkingLevel: config.GEMINI_THINKING_LEVEL,
  };
}

/** The response keys are fixed, so only sections with these titles can be filled. */
const SOAP_KEYS = ['subjective', 'objective', 'assessment', 'plan'] as const;

type SoapResponse = Record<(typeof SOAP_KEYS)[number], string>;

/** The response key for a section, matched case-insensitively on its title. */
function soapKey(title: string): keyof SoapResponse {
  const lower = title.toLowerCase();
  const key = SOAP_KEYS.find((candidate) => candidate === lower);
  if (!key) throw new UnsupportedTemplateError();
  return key;
}

function mapResponseToSections(
  template: NoteTemplateWithSections,
  response: SoapResponse,
): NoteSection[] {
  return template.sections
    .slice()
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((section) => ({
      sectionId: section.id,
      title: section.title,
      content: toStorableText(response[soapKey(section.title)]),
    }));
}

/**
 * Check the note against everything the clinician supplied to the model. The
 * background context counts, so a baseline recorded there is not flagged.
 */
function findUnsupportedNumbers(
  input: GenerateNoteInput,
  sections: NoteSection[],
): HallucinationIssue[] {
  return detectHallucinations(`${input.quickNotes}\n${input.patientContext ?? ''}`, sections);
}

/**
 * Generate a mock SOAP note for development/testing.
 * Returns a realistic fixture response without calling any LLM API.
 */
function generateMockNote(input: GenerateNoteInput): GeneratedNoteResult {
  const quickNotesLength = input.quickNotes.length;
  const content = mapResponseToSections(input.template, {
    subjective:
      'Patient reports pain level of 4/10 at rest, increasing to 6/10 with prolonged standing. States compliance with home exercise program at 80%.',
    objective:
      'Lumbar AROM: Flexion 60°, Extension 15°. Hip strength: R hip abductors 4/5. Gait: Decreased lateral trunk sway. Manual therapy to lumbar spine 15 min, therapeutic exercises 20 min.',
    assessment:
      'Patient demonstrates continued progress toward functional goals. Improved lumbar ROM and hip strength correlate with reported functional improvements.',
    plan: 'Continue PT 2x/week for 3 weeks. Progress hip strengthening. Update HEP.',
  });

  const outputChars = content.reduce((acc, s) => acc + s.content.length, 0);

  return {
    content,
    billing: {
      suggestedCodes: [
        { cptCode: '97140', description: 'Manual Therapy' },
        { cptCode: '97110', description: 'Therapeutic Exercise' },
      ],
    },
    hallucinationIssues: findUnsupportedNumbers(input, content),
    metadata: {
      model: `mock-${config.LLM_PROVIDER}`,
      inputTokens: Math.ceil(quickNotesLength / 4),
      outputTokens: Math.ceil(outputChars / 4),
      totalTokens: Math.ceil(quickNotesLength / 4) + Math.ceil(outputChars / 4),
      generationTimeMs: 0,
    },
    securityMetadata: { suspiciousPatternDetected: false, suspiciousPatternCount: 0 },
  };
}

export interface GenerateNoteInput {
  quickNotes: string;
  noteType: NoteType;
  /** Loaded template with user style overrides already applied. */
  template: NoteTemplateWithSections;
  /** Patient persistent context (server-loaded snapshot) or null. */
  patientContext: string | null;
}

/**
 * Generate a clinical note (template-driven — Plan 04-03).
 *
 * Orchestrates prompt assembly (system + user), security detection, the LLM
 * call, and post-generation hallucination detection. Does NOT handle auth,
 * rate limiting, usage tracking, persistence, or audit — those are the
 * Server Action's responsibility.
 *
 * @throws {UnsupportedTemplateError} before the model is called
 * @throws {LLMError} on LLM failures (rate limit, content blocked, timeout, etc.)
 */
export async function generateNote(
  input: GenerateNoteInput,
  userId?: string,
): Promise<GeneratedNoteResult> {
  // Checked before the model call so a template that cannot be filled spends
  // no pilot attempt and no tokens.
  input.template.sections.forEach((section) => soapKey(section.title));

  let beforeAttempt: LLMRequestConfig['beforeAttempt'];
  if (config.PILOT_MODE) {
    if (!userId) throw new PilotGenerationDenied('pilot_access_required');
    beforeAttempt = async (latestStartMs) => {
      try {
        await reservePilotAttempt(userId, latestStartMs);
        return true;
      } catch (error) {
        if (error instanceof PilotReservationExpired) return false;
        if (error instanceof PilotGenerationDenied) throw error;
        // Keep raw database diagnostics out of the logs. The code (SQLSTATE or
        // a Node errno) is enough to tell a timeout from a refused connection.
        logger.error({
          source: 'service_note_generation',
          errorType: error instanceof PilotGenerationControlMissing ? 'pilot_control_missing' : 'pilot_reservation_failed',
          dbCode: error instanceof Error && 'code' in error ? error.code : undefined,
          userId,
        }, 'Pilot generation reservation failed');
        throw new Error('Pilot generation reservation failed');
      }
    };
  }
  // SECURITY (MEDIUM-005): Detect suspicious patterns for monitoring
  // This is detection-only; we do NOT block requests based on this
  const quickNotesDetection = detectSuspiciousPatterns(input.quickNotes);
  const contextDetection = input.patientContext
    ? detectSuspiciousPatterns(input.patientContext)
    : { detected: false, count: 0 };

  const securityMetadata: PromptSecurityMetadata = {
    suspiciousPatternDetected: quickNotesDetection.detected || contextDetection.detected,
    suspiciousPatternCount: quickNotesDetection.count + contextDetection.count,
  };

  // Mock AI for development/testing (production guard above prevents misuse)
  if (config.USE_MOCK_AI) {
    await beforeAttempt?.();
    return { ...generateMockNote(input), securityMetadata };
  }

  const startTime = Date.now();

  const systemPrompt = getSystemPrompt();
  const userPrompt = assembleUserPrompt({
    noteType: input.noteType,
    sections: input.template.sections,
    quickNotes: input.quickNotes,
    patientContext: input.patientContext,
  });

  const provider = getConfiguredProvider({
    provider: config.LLM_PROVIDER,
    geminiApiKey: config.GEMINI_API_KEY,
    geminiModel: config.GEMINI_MODEL,
    geminiApiUrl: config.GEMINI_API_URL,
    geminiUseADC: config.GEMINI_USE_ADC,
  });

  const requestConfig = getRequestConfig();
  if (beforeAttempt) requestConfig.beforeAttempt = beforeAttempt;
  const result = await provider.generatePTNote(systemPrompt, userPrompt, requestConfig);
  const generationTimeMs = Date.now() - startTime;

  const sections = mapResponseToSections(input.template, result.note);

  const hallucinationIssues = findUnsupportedNumbers(input, sections);

  const { billing, alerts: billingAlerts } = countBillingUnits(result.note.billing, input.quickNotes);
  const alerts = [...(result.note.alerts ?? []), ...billingAlerts];
  // The model sometimes returns an empty goals object, which would show an empty panel.
  const { goals } = result.note;
  const hasGoals = !!goals?.shortTerm?.length || !!goals?.longTerm?.length;

  return {
    content: sections,
    billing,
    goals: hasGoals ? goals : undefined,
    alerts: alerts.length > 0 ? alerts : undefined,
    uncertainAreas: result.note.uncertainAreas,
    hallucinationIssues,
    metadata: {
      model: provider.model,
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      totalTokens: result.usage.totalTokens,
      generationTimeMs,
    },
    securityMetadata,
  };
}
