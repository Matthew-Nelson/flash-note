import { vi } from 'vitest';
import type { SessionData } from '@/server/types';
import { toFormData } from '@/test/form-data';
import { createMockSession } from '@/test/factories/session-factory';

// Import this module before the note actions so their dependencies are mocked.
const mockConfig = vi.hoisted(() => ({ PILOT_MODE: false }));
vi.mock('@/server/db/config', () => ({ config: mockConfig }));

const mockGetSession = vi.hoisted(() => vi.fn());
const mockGetRequestContext = vi.hoisted(() => vi.fn());
const mockCheckRateLimit = vi.hoisted(() => vi.fn());
const mockCheckSubscriptionAccess = vi.hoisted(() => vi.fn());
const mockGenerateNote = vi.hoisted(() => vi.fn());
const mockIncrementUsage = vi.hoisted(() => vi.fn());
const mockAuditLog = vi.hoisted(() => vi.fn());
const mockAuditLogWithClient = vi.hoisted(() => vi.fn());
const mockFindTemplateWithUserStyle = vi.hoisted(() => vi.fn());
const mockIsTemplateUsableByUser = vi.hoisted(() => vi.fn());
const mockFindPatientById = vi.hoisted(() => vi.fn());
const mockCreateClinicalNote = vi.hoisted(() => vi.fn());
const mockFindClinicalNoteById = vi.hoisted(() => vi.fn());
const mockFindClinicalNotesByScope = vi.hoisted(() => vi.fn());
const mockUpdateClinicalNoteContent = vi.hoisted(() => vi.fn());
const mockUpdateNoteFromDraft = vi.hoisted(() => vi.fn());
const mockArchiveClinicalNote = vi.hoisted(() => vi.fn());
const mockCreateInitialVersions = vi.hoisted(() => vi.fn());
const mockCreateNoteGeneration = vi.hoisted(() => vi.fn());
const mockLockNoteGeneration = vi.hoisted(() => vi.fn());
const mockLockClinicalNoteByGeneration = vi.hoisted(() => vi.fn());
const mockFindVersionTexts = vi.hoisted(() => vi.fn());
const mockCreateVersionForSection = vi.hoisted(() => vi.fn());
const mockGetPoolClient = vi.hoisted(() => vi.fn());
const mockLogger = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  child: vi.fn(),
}));

vi.mock('@/server/lib/get-session', () => ({
  getSession: mockGetSession,
}));

vi.mock('@/server/lib/request-context', () => ({
  getRequestContext: mockGetRequestContext,
}));

vi.mock('@/server/lib/rate-limit', () => ({
  checkRateLimit: mockCheckRateLimit,
  generateRateLimit: 'mock-limiter',
  apiRateLimit: 'mock-api-limiter',
}));

vi.mock('@/server/services/subscription', () => ({
  checkSubscriptionAccess: mockCheckSubscriptionAccess,
}));

vi.mock('@/server/services/note-generation', () => ({
  generateNote: mockGenerateNote,
}));

vi.mock('@/server/dal', () => ({
  findTemplateWithUserStyle: mockFindTemplateWithUserStyle,
  isTemplateUsableByUser: mockIsTemplateUsableByUser,
  findPatientById: mockFindPatientById,
  createClinicalNote: mockCreateClinicalNote,
  findClinicalNoteById: mockFindClinicalNoteById,
  findClinicalNotesByScope: mockFindClinicalNotesByScope,
  updateClinicalNoteContent: mockUpdateClinicalNoteContent,
  updateNoteFromDraft: mockUpdateNoteFromDraft,
  archiveClinicalNote: mockArchiveClinicalNote,
  createInitialVersions: mockCreateInitialVersions,
  createVersionForSection: mockCreateVersionForSection,
  createNoteGeneration: mockCreateNoteGeneration,
  lockNoteGeneration: mockLockNoteGeneration,
  lockClinicalNoteByGeneration: mockLockClinicalNoteByGeneration,
  findVersionTexts: mockFindVersionTexts,
}));

vi.mock('@/server/db', () => ({
  getPoolClient: mockGetPoolClient,
  db: { query: vi.fn() },
}));

vi.mock('@/server/dal/usage', () => ({
  incrementUsage: mockIncrementUsage,
}));

vi.mock('@/server/services/audit', () => ({
  auditService: { log: mockAuditLog, logWithClient: mockAuditLogWithClient },
}));

vi.mock('@/server/lib/logger', () => ({ logger: mockLogger }));

vi.mock('@/server/types', () => ({
  AuditAction: {
    NOTE_GENERATED: 'NOTE_GENERATED',
    NOTE_SAVED: 'NOTE_SAVED',
    NOTE_UPDATED: 'NOTE_UPDATED',
    NOTE_ARCHIVED: 'NOTE_ARCHIVED',
    ACCESS_DENIED: 'ACCESS_DENIED',
  },
}));

export {
  mockConfig,
  mockGetSession,
  mockGetRequestContext,
  mockCheckRateLimit,
  mockCheckSubscriptionAccess,
  mockGenerateNote,
  mockIncrementUsage,
  mockAuditLog,
  mockAuditLogWithClient,
  mockFindTemplateWithUserStyle,
  mockIsTemplateUsableByUser,
  mockFindPatientById,
  mockCreateClinicalNote,
  mockFindClinicalNoteById,
  mockFindClinicalNotesByScope,
  mockUpdateClinicalNoteContent,
  mockUpdateNoteFromDraft,
  mockArchiveClinicalNote,
  mockCreateInitialVersions,
  mockCreateNoteGeneration,
  mockLockNoteGeneration,
  mockLockClinicalNoteByGeneration,
  mockFindVersionTexts,
  mockCreateVersionForSection,
  mockGetPoolClient,
  mockLogger,
};

export function makeFormData(overrides: Record<string, string> = {}): FormData {
  return toFormData({
    noteType: 'daily_note',
    quickNotes: 'pt reports pain 5/10, ROM improving, strength getting better',
    ...overrides,
  });
}

export function createSession(overrides: Partial<SessionData> = {}): SessionData {
  return createMockSession({ userId: 'user-1', ...overrides });
}

export const SOAP_TEMPLATE_ID = '00000000-0000-0000-0000-000000000001';
export const SUB_ID = '00000000-0000-0000-0000-000000000011';
export const OBJ_ID = '00000000-0000-0000-0000-000000000012';
export const ASS_ID = '00000000-0000-0000-0000-000000000013';
export const PLA_ID = '00000000-0000-0000-0000-000000000014';

export const now = new Date('2026-04-18T00:00:00Z');
