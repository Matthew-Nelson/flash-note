import { describe, it, expect, vi } from 'vitest';

const mockLogger = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  child: vi.fn(),
}));

vi.mock('@/server/lib/logger', () => ({
  logger: mockLogger,
}));

describe('instrumentation', () => {
  describe('onRequestError', () => {
    it('logs the error through Pino with source, err, routePath, and method', async () => {
      const { onRequestError } = await import('./instrumentation');

      const err = new Error('Test server error');
      const request = { method: 'GET', path: '/dashboard', headers: {} };
      const context = { routeType: 'page' as const, routePath: '/dashboard' };

      await onRequestError(err, request, context as never);

      expect(mockLogger.error).toHaveBeenCalledOnce();
      expect(mockLogger.error).toHaveBeenCalledWith(
        expect.objectContaining({
          err,
          source: 'next_server',
          errorType: 'page',
          routePath: '/dashboard',
          method: 'GET',
          url: '/dashboard',
        }),
        '[page] Test server error'
      );
    });

    it('drops the query string from the logged URL', async () => {
      const { onRequestError } = await import('./instrumentation');

      const request = { method: 'GET', path: '/dashboard/patients?q=Quillfeather', headers: {} };
      const context = { routeType: 'render' as const, routePath: '/dashboard/patients' };

      await onRequestError(new Error('boom'), request, context as never);

      expect(mockLogger.error).toHaveBeenCalledWith(
        expect.objectContaining({ url: '/dashboard/patients' }),
        '[render] boom'
      );
    });

    it('includes routeType in the log message prefix', async () => {
      const { onRequestError } = await import('./instrumentation');

      const err = new Error('API failure');
      const request = { method: 'POST', path: '/api/notes', headers: {} };
      const context = { routeType: 'app-route' as const, routePath: '/api/notes' };

      await onRequestError(err, request, context as never);

      expect(mockLogger.error).toHaveBeenCalledWith(
        expect.any(Object),
        '[app-route] API failure'
      );
    });
  });
});
