import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Use a mutable env type to allow assignment in tests
const env = process.env as Record<string, string | undefined>;

describe('Server Config', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.resetModules();
    // Restore original env values
    for (const key of Object.keys(env)) {
      if (!(key in originalEnv)) delete env[key];
    }
    Object.assign(env, originalEnv);
  });

  afterEach(() => {
    // Restore original env values
    for (const key of Object.keys(env)) {
      if (!(key in originalEnv)) delete env[key];
    }
    Object.assign(env, originalEnv);
  });

  it('allows invite-only production pilot mode without Stripe credentials', async () => {
    Object.assign(env, {
      NODE_ENV: 'production',
      DATABASE_URL: 'postgres://localhost:5432/flashnote',
      PILOT_MODE: 'true',
      REGISTRATION_MODE: 'invite',
      GEMINI_API_URL: 'https://aiplatform.us.rep.googleapis.com/v1/projects/example/locations/us/publishers/google',
      GEMINI_USE_ADC: 'true',
      USE_MOCK_AI: 'false',
    });
    delete env.STRIPE_SECRET_KEY;
    delete env.STRIPE_WEBHOOK_SECRET;
    delete env.CLEANUP_SECRET;
    expect((await import('./config')).config.PILOT_MODE).toBe(true);
  });

  it('rejects pilot mode with open registration', async () => {
    Object.assign(env, {
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://localhost:5432/flashnote',
      PILOT_MODE: 'true',
      REGISTRATION_MODE: 'open',
      USE_MOCK_AI: 'true',
    });
    vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit called'); });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(import('./config')).rejects.toThrow('process.exit called');
    expect(log).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ PILOT_MODE: expect.any(Array) }));
  });

  // L-7 fix: DATABASE_URL must start with postgres:// or postgresql://
  describe('DATABASE_URL validation', () => {
    it('should accept postgres:// prefix', async () => {
      env.DATABASE_URL = 'postgres://localhost:5432/flashnote';
      env.NODE_ENV = 'test';
      env.USE_MOCK_AI = 'true';

      const { config } = await import('./config');
      expect(config.DATABASE_URL).toBe('postgres://localhost:5432/flashnote');
    });

    it('should accept postgresql:// prefix', async () => {
      env.DATABASE_URL = 'postgresql://localhost:5432/flashnote';
      env.NODE_ENV = 'test';
      env.USE_MOCK_AI = 'true';

      const { config } = await import('./config');
      expect(config.DATABASE_URL).toBe('postgresql://localhost:5432/flashnote');
    });

    it('should reject non-postgres URLs', async () => {
      env.DATABASE_URL = 'mysql://localhost:3306/flashnote';
      env.NODE_ENV = 'test';

      const mockExit = vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('process.exit called');
      });
      vi.spyOn(console, 'error').mockImplementation(() => {});

      await expect(import('./config')).rejects.toThrow('process.exit called');
      expect(mockExit).toHaveBeenCalledWith(1);
    });

    it('should reject plain URLs without postgres prefix', async () => {
      env.DATABASE_URL = 'https://db.example.com/flashnote';
      env.NODE_ENV = 'test';

      const mockExit = vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('process.exit called');
      });
      vi.spyOn(console, 'error').mockImplementation(() => {});

      await expect(import('./config')).rejects.toThrow('process.exit called');
      expect(mockExit).toHaveBeenCalledWith(1);
    });

    it('should reject missing DATABASE_URL', async () => {
      delete env.DATABASE_URL;
      env.NODE_ENV = 'test';

      const mockExit = vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('process.exit called');
      });
      vi.spyOn(console, 'error').mockImplementation(() => {});

      await expect(import('./config')).rejects.toThrow('process.exit called');
      expect(mockExit).toHaveBeenCalledWith(1);
    });
  });

  describe('NODE_ENV validation', () => {
    it('should default to development when not set', async () => {
      env.DATABASE_URL = 'postgres://localhost:5432/flashnote';
      env.USE_MOCK_AI = 'true';
      delete env.NODE_ENV;

      const { config } = await import('./config');
      expect(config.NODE_ENV).toBe('development');
    });

    it('should accept valid NODE_ENV values', async () => {
      env.DATABASE_URL = 'postgres://localhost:5432/flashnote';
      env.NODE_ENV = 'test';
      env.GEMINI_API_KEY = 'test-key';

      const { config } = await import('./config');
      expect(config.NODE_ENV).toBe('test');
    });
  });

  describe('LLM config validation', () => {
    it('should reject USE_MOCK_AI in production', async () => {
      env.DATABASE_URL = 'postgres://localhost:5432/flashnote';
      env.NODE_ENV = 'production';
      env.USE_MOCK_AI = 'true';

      const mockExit = vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('process.exit called');
      });
      vi.spyOn(console, 'error').mockImplementation(() => {});

      await expect(import('./config')).rejects.toThrow('process.exit called');
      expect(mockExit).toHaveBeenCalledWith(1);
    });

    it('should accept USE_MOCK_AI without API key in non-production', async () => {
      env.DATABASE_URL = 'postgres://localhost:5432/flashnote';
      env.NODE_ENV = 'test';
      env.USE_MOCK_AI = 'true';
      delete env.GEMINI_API_KEY;

      const { config } = await import('./config');
      expect(config.USE_MOCK_AI).toBe(true);
      expect(config.GEMINI_API_KEY).toBeUndefined();
    });

    it('should parse USE_MOCK_AI=false as boolean false', async () => {
      env.DATABASE_URL = 'postgres://localhost:5432/flashnote';
      env.NODE_ENV = 'test';
      env.USE_MOCK_AI = 'false';
      env.GEMINI_API_KEY = 'test-key';

      const { config } = await import('./config');
      expect(config.USE_MOCK_AI).toBe(false);
    });

    it('should parse GEMINI_USE_ADC=false as boolean false', async () => {
      env.DATABASE_URL = 'postgres://localhost:5432/flashnote';
      env.NODE_ENV = 'test';
      env.LLM_PROVIDER = 'gemini';
      env.GEMINI_API_KEY = 'test-key';
      env.GEMINI_USE_ADC = 'false';

      const { config } = await import('./config');
      expect(config.GEMINI_USE_ADC).toBe(false);
    });

    it('should reject missing GEMINI_API_KEY when LLM_PROVIDER=gemini', async () => {
      env.DATABASE_URL = 'postgres://localhost:5432/flashnote';
      env.NODE_ENV = 'test';
      env.LLM_PROVIDER = 'gemini';
      delete env.GEMINI_API_KEY;
      delete env.USE_MOCK_AI;

      const mockExit = vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('process.exit called');
      });
      vi.spyOn(console, 'error').mockImplementation(() => {});

      await expect(import('./config')).rejects.toThrow('process.exit called');
      expect(mockExit).toHaveBeenCalledWith(1);
    });

    it('should accept GEMINI_API_KEY when LLM_PROVIDER=gemini', async () => {
      env.DATABASE_URL = 'postgres://localhost:5432/flashnote';
      env.NODE_ENV = 'test';
      env.LLM_PROVIDER = 'gemini';
      env.GEMINI_API_KEY = 'test-gemini-key';

      const { config } = await import('./config');
      expect(config.LLM_PROVIDER).toBe('gemini');
      expect(config.GEMINI_API_KEY).toBe('test-gemini-key');
    });

    it('should reject the removed claude provider instead of ignoring it', async () => {
      env.DATABASE_URL = 'postgres://localhost:5432/flashnote';
      env.NODE_ENV = 'test';
      env.LLM_PROVIDER = 'claude';
      env.GEMINI_API_KEY = 'test-key';

      const mockExit = vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('process.exit called');
      });
      vi.spyOn(console, 'error').mockImplementation(() => {});

      await expect(import('./config')).rejects.toThrow('process.exit called');
      expect(mockExit).toHaveBeenCalledWith(1);
    });

    it('should reject direct Gemini API URL in production', async () => {
      env.DATABASE_URL = 'postgres://localhost:5432/flashnote';
      env.NODE_ENV = 'production';
      env.LLM_PROVIDER = 'gemini';
      env.GEMINI_API_KEY = 'test-key';
      // Default URL points to generativelanguage.googleapis.com

      const mockExit = vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('process.exit called');
      });
      vi.spyOn(console, 'error').mockImplementation(() => {});

      await expect(import('./config')).rejects.toThrow('process.exit called');
      expect(mockExit).toHaveBeenCalledWith(1);
    });

    it('should accept Vertex AI URL in production', async () => {
      env.DATABASE_URL = 'postgres://localhost:5432/flashnote';
      env.NODE_ENV = 'production';
      env.LLM_PROVIDER = 'gemini';
      env.GEMINI_API_KEY = 'test-key';
      env.GEMINI_API_URL = 'https://us-central1-aiplatform.googleapis.com/v1';
      env.STRIPE_SECRET_KEY = 'sk_test_prod_key';
      env.STRIPE_WEBHOOK_SECRET = 'whsec_prod_secret';
      env.CLEANUP_SECRET = 'a'.repeat(32);

      const { config } = await import('./config');
      expect(config.GEMINI_API_URL).toBe('https://us-central1-aiplatform.googleapis.com/v1');
    });

    describe('GEMINI_API_URL in production', () => {
      const path = '/v1/projects/example/locations/us/publishers/google';

      beforeEach(() => {
        Object.assign(env, {
          DATABASE_URL: 'postgres://localhost:5432/flashnote',
          NODE_ENV: 'production',
          LLM_PROVIDER: 'gemini',
          GEMINI_USE_ADC: 'true',
          STRIPE_SECRET_KEY: 'sk_test_prod_key',
          STRIPE_WEBHOOK_SECRET: 'whsec_prod_secret',
          CLEANUP_SECRET: 'a'.repeat(32),
        });
      });

      it.each([
        `https://aiplatform.googleapis.com${path}`,
        `https://us-central1-aiplatform.googleapis.com${path}`,
        `https://northamerica-northeast1-aiplatform.googleapis.com${path}`,
        `https://aiplatform.us.rep.googleapis.com${path}`,
        `https://aiplatform.eu.rep.googleapis.com${path}`,
        `http://localhost:4010${path}`,
        `http://127.0.0.1:4010${path}`,
        `http://[::1]:4010${path}`,
      ])('accepts %s', async (url) => {
        env.GEMINI_API_URL = url;

        const { config } = await import('./config');
        expect(config.GEMINI_API_URL).toBe(url);
      });

      it.each([
        `https://generativelanguage.googleapis.com${path}`,
        `https://example.com${path}`,
        `https://aiplatform.googleapis.com.example.com${path}`,
        `https://example.com/aiplatform.googleapis.com${path}`,
        `https://aiplatform.googleapis.com@example.com${path}`,
        `https://user:pw@aiplatform.googleapis.com${path}`,
        `https://notaiplatform.googleapis.com${path}`,
        `https://evil-aiplatform.googleapis.com${path}`,
        `https://aiplatform.mars.rep.googleapis.com${path}`,
        `http://us-central1-aiplatform.googleapis.com${path}`,
        `http://localhost.example.com${path}`,
        `http://192.168.0.10${path}`,
        `https://localhost${path}`,
      ])('refuses %s', async (url) => {
        env.GEMINI_API_URL = url;
        vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit called'); });
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});

        await expect(import('./config')).rejects.toThrow('process.exit called');
        expect(log).toHaveBeenCalledWith(expect.any(String), { GEMINI_API_URL: expect.any(Array) });
      });
    });

    it('should accept GEMINI_USE_ADC without GEMINI_API_KEY', async () => {
      env.DATABASE_URL = 'postgres://localhost:5432/flashnote';
      env.NODE_ENV = 'test';
      env.LLM_PROVIDER = 'gemini';
      env.GEMINI_USE_ADC = 'true';
      delete env.GEMINI_API_KEY;

      const { config } = await import('./config');
      expect(config.GEMINI_USE_ADC).toBe(true);
      expect(config.GEMINI_API_KEY).toBeUndefined();
    });

    it('should accept Vertex AI with ADC in production', async () => {
      env.DATABASE_URL = 'postgres://localhost:5432/flashnote';
      env.NODE_ENV = 'production';
      env.LLM_PROVIDER = 'gemini';
      env.GEMINI_USE_ADC = 'true';
      env.GEMINI_API_URL = 'https://us-central1-aiplatform.googleapis.com/v1';
      env.STRIPE_SECRET_KEY = 'sk_test_prod_key';
      env.STRIPE_WEBHOOK_SECRET = 'whsec_prod_secret';
      env.CLEANUP_SECRET = 'a'.repeat(32);
      delete env.GEMINI_API_KEY;

      const { config } = await import('./config');
      expect(config.GEMINI_USE_ADC).toBe(true);
    });

    it('should use default LLM config values', async () => {
      env.DATABASE_URL = 'postgres://localhost:5432/flashnote';
      env.NODE_ENV = 'test';
      env.USE_MOCK_AI = 'true';

      const { config } = await import('./config');
      expect(config.LLM_PROVIDER).toBe('gemini');
      expect(config.GEMINI_MODEL).toBe('gemini-3.5-flash-lite');
      expect(config.GEMINI_MAX_TOKENS).toBe(8000);
      expect(config.GEMINI_THINKING_LEVEL).toBe('MEDIUM');
      expect(config.GEMINI_TIMEOUT_MS).toBe(30000);
    });

    it('should ignore a temperature left in the environment', async () => {
      env.DATABASE_URL = 'postgres://localhost:5432/flashnote';
      env.NODE_ENV = 'test';
      env.GEMINI_API_KEY = 'test-key';
      env.GEMINI_TEMPERATURE = 'warm';

      const { config } = await import('./config');
      expect(config).not.toHaveProperty('GEMINI_TEMPERATURE');
    });
  });

  describe('Stripe config validation', () => {
    it('should reject missing STRIPE_SECRET_KEY in production', async () => {
      env.DATABASE_URL = 'postgres://localhost:5432/flashnote';
      env.NODE_ENV = 'production';
      env.LLM_PROVIDER = 'gemini';
      env.GEMINI_USE_ADC = 'true';
      env.GEMINI_API_URL = 'https://us-central1-aiplatform.googleapis.com/v1';
      env.STRIPE_WEBHOOK_SECRET = 'whsec_prod_secret';
      delete env.STRIPE_SECRET_KEY;

      const mockExit = vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('process.exit called');
      });
      vi.spyOn(console, 'error').mockImplementation(() => {});

      await expect(import('./config')).rejects.toThrow('process.exit called');
      expect(mockExit).toHaveBeenCalledWith(1);
    });

    it('should reject missing STRIPE_WEBHOOK_SECRET in production', async () => {
      env.DATABASE_URL = 'postgres://localhost:5432/flashnote';
      env.NODE_ENV = 'production';
      env.LLM_PROVIDER = 'gemini';
      env.GEMINI_USE_ADC = 'true';
      env.GEMINI_API_URL = 'https://us-central1-aiplatform.googleapis.com/v1';
      env.STRIPE_SECRET_KEY = 'sk_test_prod_key';
      delete env.STRIPE_WEBHOOK_SECRET;

      const mockExit = vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('process.exit called');
      });
      vi.spyOn(console, 'error').mockImplementation(() => {});

      await expect(import('./config')).rejects.toThrow('process.exit called');
      expect(mockExit).toHaveBeenCalledWith(1);
    });

    it('should accept Stripe keys as optional in non-production', async () => {
      env.DATABASE_URL = 'postgres://localhost:5432/flashnote';
      env.NODE_ENV = 'test';
      env.USE_MOCK_AI = 'true';
      delete env.STRIPE_SECRET_KEY;
      delete env.STRIPE_WEBHOOK_SECRET;

      const { config } = await import('./config');
      expect(config.STRIPE_SECRET_KEY).toBeUndefined();
      expect(config.STRIPE_WEBHOOK_SECRET).toBeUndefined();
    });

    it('should reject missing CLEANUP_SECRET in production', async () => {
      env.DATABASE_URL = 'postgres://localhost:5432/flashnote';
      env.NODE_ENV = 'production';
      env.LLM_PROVIDER = 'gemini';
      env.GEMINI_USE_ADC = 'true';
      env.GEMINI_API_URL = 'https://us-central1-aiplatform.googleapis.com/v1';
      env.STRIPE_SECRET_KEY = 'sk_test_prod_key';
      env.STRIPE_WEBHOOK_SECRET = 'whsec_prod_secret';
      delete env.CLEANUP_SECRET;

      const mockExit = vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('process.exit called');
      });
      vi.spyOn(console, 'error').mockImplementation(() => {});

      await expect(import('./config')).rejects.toThrow('process.exit called');
      expect(mockExit).toHaveBeenCalledWith(1);
    });

    it('should accept missing CLEANUP_SECRET in non-production', async () => {
      env.DATABASE_URL = 'postgres://localhost:5432/flashnote';
      env.NODE_ENV = 'test';
      env.USE_MOCK_AI = 'true';
      delete env.CLEANUP_SECRET;

      const { config } = await import('./config');
      expect(config.CLEANUP_SECRET).toBeUndefined();
    });
  });

  describe('TRUSTED_PROXY_COUNT', () => {
    it('should default to 1 when env var is absent', async () => {
      env.DATABASE_URL = 'postgres://localhost:5432/flashnote';
      env.NODE_ENV = 'test';
      env.USE_MOCK_AI = 'true';
      delete env.TRUSTED_PROXY_COUNT;

      const { config } = await import('./config');
      expect(config.TRUSTED_PROXY_COUNT).toBe(1);
    });

    it('should coerce string "2" to integer 2', async () => {
      env.DATABASE_URL = 'postgres://localhost:5432/flashnote';
      env.NODE_ENV = 'test';
      env.USE_MOCK_AI = 'true';
      env.TRUSTED_PROXY_COUNT = '2';

      const { config } = await import('./config');
      expect(config.TRUSTED_PROXY_COUNT).toBe(2);
    });

    it('should reject a non-integer string value', async () => {
      env.DATABASE_URL = 'postgres://localhost:5432/flashnote';
      env.NODE_ENV = 'test';
      env.USE_MOCK_AI = 'true';
      env.TRUSTED_PROXY_COUNT = 'abc';

      const mockExit = vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('process.exit called');
      });
      vi.spyOn(console, 'error').mockImplementation(() => {});

      await expect(import('./config')).rejects.toThrow('process.exit called');
      expect(mockExit).toHaveBeenCalledWith(1);
    });

    it('should reject a float value like "1.5" (.int() constraint)', async () => {
      env.DATABASE_URL = 'postgres://localhost:5432/flashnote';
      env.NODE_ENV = 'test';
      env.USE_MOCK_AI = 'true';
      env.TRUSTED_PROXY_COUNT = '1.5';

      const mockExit = vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('process.exit called');
      });
      vi.spyOn(console, 'error').mockImplementation(() => {});

      await expect(import('./config')).rejects.toThrow('process.exit called');
      expect(mockExit).toHaveBeenCalledWith(1);
    });

    it('should reject a negative value like "-1" (.min(0) constraint)', async () => {
      env.DATABASE_URL = 'postgres://localhost:5432/flashnote';
      env.NODE_ENV = 'test';
      env.USE_MOCK_AI = 'true';
      env.TRUSTED_PROXY_COUNT = '-1';

      const mockExit = vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('process.exit called');
      });
      vi.spyOn(console, 'error').mockImplementation(() => {});

      await expect(import('./config')).rejects.toThrow('process.exit called');
      expect(mockExit).toHaveBeenCalledWith(1);
    });

    it('should reject a value exceeding the upper bound (.max(10) constraint)', async () => {
      env.DATABASE_URL = 'postgres://localhost:5432/flashnote';
      env.NODE_ENV = 'test';
      env.USE_MOCK_AI = 'true';
      env.TRUSTED_PROXY_COUNT = '99';

      const mockExit = vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('process.exit called');
      });
      vi.spyOn(console, 'error').mockImplementation(() => {});

      await expect(import('./config')).rejects.toThrow('process.exit called');
      expect(mockExit).toHaveBeenCalledWith(1);
    });
  });

  describe('EDGE_SECRETS', () => {
    const current = 'current-edge-secret-0123456789abcdef';
    const next = 'next-edge-secret-0123456789abcdefghi';

    beforeEach(() => {
      env.DATABASE_URL = 'postgres://localhost:5432/flashnote';
      env.NODE_ENV = 'test';
      env.USE_MOCK_AI = 'true';
    });

    it.each([
      ['unset', undefined, []],
      ['empty', '', []],
      ['one secret', current, [current]],
      ['two secrets for a rotation', `${current}, ${next}`, [current, next]],
    ])('parses %s', async (_label, value, expected) => {
      if (value === undefined) delete env.EDGE_SECRETS;
      else env.EDGE_SECRETS = value;

      expect((await import('./config')).config.EDGE_SECRETS).toEqual(expected);
    });

    it.each([
      ['a short secret', 'too-short'],
      ['a short second secret', `${current},too-short`],
      ['three secrets', `${current},${next},${current}`],
    ])('rejects %s without printing it', async (_label, value) => {
      env.EDGE_SECRETS = value;
      vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('process.exit called');
      });
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

      await expect(import('./config')).rejects.toThrow('process.exit called');
      const printed = JSON.stringify(consoleError.mock.calls);
      expect(printed).toContain('EDGE_SECRETS');
      expect(printed).not.toContain('too-short');
      expect(printed).not.toContain(current);
    });
  });

  // `next build` imports server modules in production mode, but Cloud Run
  // supplies secrets only at deploy, so the build environment has none.
  describe('next build phase', () => {
    function clearRuntimeSecrets(): void {
      for (const key of [
        'DATABASE_URL', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'CLEANUP_SECRET',
        'GEMINI_API_KEY', 'GEMINI_USE_ADC', 'GEMINI_API_URL',
        'LLM_PROVIDER', 'USE_MOCK_AI', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN',
      ]) {
        delete env[key];
      }
    }

    it('loads in production with no runtime secrets during next build', async () => {
      clearRuntimeSecrets();
      env.NODE_ENV = 'production';
      env.NEXT_PHASE = 'phase-production-build';
      const mockExit = vi.spyOn(process, 'exit');

      const { config, isBuildPhase } = await import('./config');

      expect(mockExit).not.toHaveBeenCalled();
      expect(isBuildPhase).toBe(true);
      // Unroutable (.invalid) so any build-time connection attempt fails loudly
      expect(new URL(config.DATABASE_URL).hostname).toMatch(/\.invalid$/);
    });

    it('still rejects a malformed value during next build', async () => {
      clearRuntimeSecrets();
      env.NODE_ENV = 'production';
      env.NEXT_PHASE = 'phase-production-build';
      env.DATABASE_URL = 'mysql://localhost:3306/flashnote';
      const mockExit = vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('process.exit called');
      });
      vi.spyOn(console, 'error').mockImplementation(() => {});

      await expect(import('./config')).rejects.toThrow('process.exit called');
      expect(mockExit).toHaveBeenCalledWith(1);
    });

    it('exits at production runtime with the same missing secrets', async () => {
      clearRuntimeSecrets();
      env.NODE_ENV = 'production';
      delete env.NEXT_PHASE;
      const mockExit = vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('process.exit called');
      });
      vi.spyOn(console, 'error').mockImplementation(() => {});

      await expect(import('./config')).rejects.toThrow('process.exit called');
      expect(mockExit).toHaveBeenCalledWith(1);
    });
  });

  describe('constants', () => {
    it('should export BCRYPT_ROUNDS as 12', async () => {
      env.DATABASE_URL = 'postgres://localhost:5432/flashnote';
      env.NODE_ENV = 'test';
      env.USE_MOCK_AI = 'true';

      const { BCRYPT_ROUNDS } = await import('./config');
      expect(BCRYPT_ROUNDS).toBe(12);
    });

    it('should export LEGAL_DOCUMENT_VERSIONS', async () => {
      env.DATABASE_URL = 'postgres://localhost:5432/flashnote';
      env.NODE_ENV = 'test';
      env.USE_MOCK_AI = 'true';

      const { LEGAL_DOCUMENT_VERSIONS } = await import('./config');
      expect(LEGAL_DOCUMENT_VERSIONS).toEqual({
        baa: '0.1',
        terms_of_service: '0.1',
        privacy_policy: '0.1',
      });
    });
  });
});
