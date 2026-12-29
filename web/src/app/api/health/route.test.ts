import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockCheck = vi.hoisted(() => vi.fn<() => Promise<boolean>>());
vi.mock('@/server/dal/health', () => ({ checkDbHealth: mockCheck }));

const ok = { status: 'ok', db: 'connected' };
const degraded = { status: 'degraded', db: 'unreachable' };

describe('GET /api/health', () => {
  let read: () => Promise<unknown>;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetModules();
    const { GET } = await import('./route');
    read = async () => {
      const response = await GET();
      expect(response.status).toBe(200);
      return response.json();
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('checks the database once for calls close together', async () => {
    mockCheck.mockResolvedValue(true);

    expect(await Promise.all([read(), read(), read()])).toEqual([ok, ok, ok]);
    vi.advanceTimersByTime(9_999);
    expect(await read()).toEqual(ok);
    expect(mockCheck).toHaveBeenCalledOnce();
  });

  it('notices an outage and a recovery after ten seconds', async () => {
    mockCheck.mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    expect(await read()).toEqual(ok);
    vi.advanceTimersByTime(10_000);
    expect(await read()).toEqual(degraded);
    vi.advanceTimersByTime(10_000);
    expect(await read()).toEqual(ok);
  });
});
