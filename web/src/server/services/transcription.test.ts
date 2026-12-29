import { describe, expect, it, vi } from 'vitest';

const mockConfig = vi.hoisted(() => ({ USE_MOCK_AI: false }));
vi.mock('@/server/db/config', () => ({ config: mockConfig }));

const { matchesAudioType, readAudio, transcribe } = await import('./transcription');

describe('transcription', () => {
  it('never returns mock text unless mock AI is on', () => {
    expect(() => transcribe(new Uint8Array(), 'audio/webm')).toThrow('No transcription provider');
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
