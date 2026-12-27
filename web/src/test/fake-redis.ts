/**
 * In-memory stand-in for the Upstash client, so tests can run the real
 * `@upstash/ratelimit` limiters and see requests blocked.
 *
 * `evalsha` follows the library's single-region sliding-window script
 * (`slidingWindowLimitScript` in its dist/index.js), including the part tests
 * rely on: a refused request is not counted.
 */

type Mode = 'ok' | 'hang' | 'throw';

const counts = new Map<string, number>();
let mode: Mode = 'ok';

export function setFakeRedisMode(next: Mode): void {
  mode = next;
}

export function resetFakeRedis(): void {
  counts.clear();
  mode = 'ok';
}

export const fakeRedis = {
  evalsha(
    _hash: string,
    [currentKey, previousKey]: [string, string],
    args: [number, number, number, number]
  ): Promise<[number, number]> {
    if (mode === 'hang') return new Promise(() => {});
    // The real client puts the command, and so the rate limit key, in its message
    if (mode === 'throw') {
      return Promise.reject(new Error(`ERR unavailable, command was: ${JSON.stringify(['evalsha', currentKey, ...args])}`));
    }

    const [tokens, now, window, incrementBy] = args;
    const current = counts.get(currentKey) ?? 0;
    const previous = Math.floor((1 - (now % window) / window) * (counts.get(previousKey) ?? 0));
    if (previous + current >= tokens) return Promise.resolve([-1, tokens]);

    counts.set(currentKey, current + incrementBy);
    return Promise.resolve([tokens - (current + incrementBy + previous), tokens]);
  },
};
