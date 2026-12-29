import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

describe('createRequestLogger', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('returns the base logger when no trace header is present', async () => {
    const { createRequestLogger } = await import('./request-logger');
    const { logger } = await import('./logger');

    const mockRequest = {
      headers: new Headers({}),
    } as unknown as import('next/server').NextRequest;

    const result = createRequestLogger(mockRequest);
    expect(result).toBe(logger);
  });

  it('returns the base logger when GOOGLE_CLOUD_PROJECT is not set', async () => {
    delete process.env.GOOGLE_CLOUD_PROJECT;
    const { createRequestLogger } = await import('./request-logger');
    const { logger } = await import('./logger');

    const mockRequest = {
      headers: new Headers({
        'x-cloud-trace-context': 'abc123/def456;o=1',
      }),
    } as unknown as import('next/server').NextRequest;

    const result = createRequestLogger(mockRequest);
    expect(result).toBe(logger);
  });

  it('returns a child logger with trace fields when both header and project ID are present', async () => {
    process.env.GOOGLE_CLOUD_PROJECT = 'my-project';

    // We need to re-import to pick up the env change, but the module is cached.
    // Instead, test the child logger creation logic directly.
    const { createRequestLogger } = await import('./request-logger');
    const { logger } = await import('./logger');

    // Spy on logger.child to verify it's called with correct args
    const childSpy = vi.spyOn(logger, 'child');
    const mockChild = {
      info: vi.fn(),
      error: vi.fn(),
      warn: vi.fn(),
      debug: vi.fn(),
    };
    childSpy.mockReturnValue(mockChild as unknown as ReturnType<typeof logger.child>);

    const mockRequest = {
      headers: new Headers({
        'x-cloud-trace-context': 'abc123def456/789012;o=1',
      }),
    } as unknown as import('next/server').NextRequest;

    const result = createRequestLogger(mockRequest);
    expect(result).toBe(mockChild);
    expect(childSpy).toHaveBeenCalledWith({
      'logging.googleapis.com/trace': 'projects/my-project/traces/abc123def456',
      'logging.googleapis.com/spanId': '789012',
    });
  });

  it('returns a child logger without spanId when trace header has no span', async () => {
    process.env.GOOGLE_CLOUD_PROJECT = 'my-project';
    const { createRequestLogger } = await import('./request-logger');
    const { logger } = await import('./logger');

    const childSpy = vi.spyOn(logger, 'child');
    const mockChild = {
      info: vi.fn(),
      error: vi.fn(),
      warn: vi.fn(),
      debug: vi.fn(),
    };
    childSpy.mockReturnValue(mockChild as unknown as ReturnType<typeof logger.child>);

    const mockRequest = {
      headers: new Headers({
        'x-cloud-trace-context': 'abc123def456',
      }),
    } as unknown as import('next/server').NextRequest;

    const result = createRequestLogger(mockRequest);
    expect(result).toBe(mockChild);
    expect(childSpy).toHaveBeenCalledWith({
      'logging.googleapis.com/trace': 'projects/my-project/traces/abc123def456',
    });
  });
});
