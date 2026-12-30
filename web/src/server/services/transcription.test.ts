import { describe, expect, it, vi } from 'vitest';

const mockConfig = vi.hoisted(() => ({ USE_MOCK_AI: false }));
const mockEnabled = vi.hoisted(() => vi.fn());
vi.mock('@/server/db/config', () => ({ config: mockConfig }));
vi.mock('@/server/dal/pilot-generation', () => ({ isDictationEnabled: mockEnabled }));

const { isTranscriptionAvailable, matchesAudioType, readAudio } = await import('./transcription');

describe('transcription', () => {
  it('is available only while an operator has it on', async () => {
    mockEnabled.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await isTranscriptionAvailable()).toBe(false);
    expect(await isTranscriptionAvailable()).toBe(true);
  });

  it('joins an upload that arrives in pieces', async () => {
    const pieces = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        controller.enqueue(new Uint8Array([3]));
        controller.close();
      },
    });
    expect([...(await readAudio(pieces)) ?? []]).toEqual([1, 2, 3]);
    expect(await readAudio(null)).toHaveLength(0);
  });

  it('does not take a file cut off inside its signature', () => {
    expect(matchesAudioType(new Uint8Array([0x1a, 0x45]), 'audio/webm')).toBe(false);
  });
});
