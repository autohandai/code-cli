/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import stringWidth from 'string-width';
import stripAnsi from 'strip-ansi';
import type { SlashCommandContext } from '../../src/core/slashCommandTypes.js';
import type { LoadedConfig } from '../../src/types.js';
import type { SessionMetadata } from '../../src/session/types.js';

const PROJECT_ROOT = '/Users/test/project';

function makeSession(overrides: Partial<SessionMetadata> = {}): SessionMetadata {
  return {
    sessionId: 'session-1',
    createdAt: '2026-06-01T10:00:00.000Z',
    lastActiveAt: '2026-06-01T11:30:00.000Z',
    closedAt: '2026-06-01T11:30:00.000Z',
    projectPath: PROJECT_ROOT,
    projectName: 'project',
    model: 'gpt-5.5',
    messageCount: 4,
    status: 'completed',
    client: 'terminal',
    usage: {
      totalTokens: 120_000,
      promptTokens: 80_000,
      completionTokens: 40_000,
      turnCount: 2,
      tokenUsageStatus: 'actual',
      updatedAt: '2026-06-01T11:30:00.000Z',
    },
    ...overrides,
  };
}

function makeContext(overrides: Partial<SlashCommandContext> = {}): SlashCommandContext {
  const config: LoadedConfig = {
    configPath: '/tmp/autohand-config.json',
    provider: 'openai',
    openai: {
      apiKey: 'test-key',
      model: 'gpt-5.5',
      reasoningEffort: 'high',
      contextWindow: 258_000,
    },
    permissions: {
      mode: 'interactive',
    },
    auth: {
      token: 'test-token',
      user: {
        id: 'user-1',
        email: 'user@example.com',
        name: 'Test User',
      },
    },
    features: {
      usageV2: true,
      cliUsageV2: true,
    },
  };
  const listSessions = vi.fn(async () => [
    makeSession({
      sessionId: 'session-1',
      createdAt: '2026-06-08T10:00:00.000Z',
      lastActiveAt: '2026-06-08T12:00:00.000Z',
      closedAt: '2026-06-08T12:00:00.000Z',
      usage: {
        totalTokens: 120_000,
        promptTokens: 80_000,
        completionTokens: 40_000,
        turnCount: 2,
        tokenUsageStatus: 'actual',
        updatedAt: '2026-06-08T12:00:00.000Z',
      },
    }),
    makeSession({
      sessionId: 'session-2',
      createdAt: '2026-06-09T10:00:00.000Z',
      lastActiveAt: '2026-06-09T11:00:00.000Z',
      closedAt: '2026-06-09T11:00:00.000Z',
      usage: {
        totalTokens: 80_000,
        promptTokens: 60_000,
        completionTokens: 20_000,
        turnCount: 1,
        tokenUsageStatus: 'actual',
        updatedAt: '2026-06-09T11:00:00.000Z',
      },
    }),
  ]);

  return {
    promptModelSelection: vi.fn(),
    createAgentsFile: vi.fn(),
    resetConversation: vi.fn(),
    sessionManager: {
      getCurrentSession: () => ({ metadata: { sessionId: 'session-1' } }),
      listSessions,
    } as unknown as SlashCommandContext['sessionManager'],
    memoryManager: {} as SlashCommandContext['memoryManager'],
    permissionManager: {} as SlashCommandContext['permissionManager'],
    llm: {
      isAvailable: vi.fn(async () => true),
    } as unknown as SlashCommandContext['llm'],
    workspaceRoot: '/Users/test/project',
    provider: 'openai',
    model: 'gpt-5.5',
    config,
    getContextPercentLeft: () => 90,
    getContextWindow: () => 258_000,
    getTotalTokensUsed: () => 37_500,
    getTokenUsageStatus: () => 'actual',
    isFeatureEnabled: (key, localDefault) => key === 'cli_usage_v2' || key === 'usage_v2' || Boolean(localDefault),
    ...overrides,
  };
}

describe('/usage command', () => {
  it.each(['custom:tatch', 'openai', 'openrouter', 'ollama', 'autohandai'] as const)('does not load Autohand quotas for %s outside Autohand Cloud', async (provider) => {
    const { usage } = await import('../../src/commands/usage.js');
    const getAccountEntitlement = vi.fn(async () => ({ tier: 'free', freeRemaining: 0 }));
    const ctx = makeContext({ provider, getAccountEntitlement });
    ctx.config = { ...ctx.config!, provider, autohandai: { plan: provider === 'autohandai' ? 'local' : 'cloud', model: 'moa' } };
    const output = stripAnsi(await usage(ctx));
    expect(getAccountEntitlement).not.toHaveBeenCalled();
    expect(output).not.toContain('Autohand plan');
    expect(output).not.toContain('Quota windows');
    expect(output).toContain('No Autohand rate limits or quotas apply to this provider.');
    expect(output).toContain('Token activity');
  });
  it('shows the Free 200-request monthly hard stop in the plan allowance', async () => {
    const { formatAccountPlanAllowance } = await import('../../src/commands/usage.js');
    expect(formatAccountPlanAllowance({
      tier: 'free',
      freeRemaining: 20,
      limits: {
        displayName: 'Autohand Code (Free)',
        messagesPer5h: 20,
        messagesPer24h: null,
        messagesPerWeek: null,
        messagesPerMonth: 200,
        rpm: 10,
        inputTokensPerMinute: null,
        outputTokensPerMinute: null,
        requiresEligibility: true,
        perSeat: false,
        models: ['fantail'],
      },
    })).toBe('20 requests / 5 hours · 200 requests / month');
  });
  it('formats Max throughput as exactly four times Pro', async () => {
    const { formatAccountPlanThroughput } = await import('../../src/commands/usage.js');
    expect(formatAccountPlanThroughput({
      tier: 'max',
      freeRemaining: null,
      limits: {
        displayName: 'Autohand Code Max',
        messagesPer5h: 1000,
        messagesPer24h: null,
        messagesPerWeek: 10_000,
        rpm: 4000,
        inputTokensPerMinute: 2_000_000,
        outputTokensPerMinute: 320_000,
        requiresEligibility: false,
        perSeat: false,
        models: ['fantail', 'moa'],
      },
    })).toBe('4K requests / minute · 2M uncached input tokens / minute · 320K output tokens / minute');
  });

  it('shows the signed-in Autohand plan, request quotas, and throughput above token activity', async () => {
    const { usage } = await import('../../src/commands/usage.js');
    const output = await usage(makeContext({
      provider: 'autohandai',
      config: {
        configPath: '/tmp/autohand-config.json',
        provider: 'autohandai',
        autohandai: {
          plan: 'cloud',
          authMode: 'account',
          accountToken: 'account-token',
          model: 'fantail',
        },
        auth: {
          token: 'account-token',
          user: { id: 'user-1', email: 'user@example.com', name: 'Test User' },
        },
        features: { cliUsageV2: true },
      },
      getAccountEntitlement: vi.fn(async () => ({
        tier: 'pro',
        freeRemaining: null,
        limits: {
          displayName: 'Autohand Code Pro',
          messagesPer5h: 250,
          messagesPer24h: 1000,
          messagesPerWeek: 7000,
          rpm: 1000,
          inputTokensPerMinute: 500_000,
          outputTokensPerMinute: 80_000,
          requiresEligibility: false,
          perSeat: false,
          models: ['fantail', 'moa'],
        },
        quota: {
          available: true,
          window5h: {
            used: 12,
            remaining: 238,
            limit: 250,
            resetAt: '2026-09-01T06:00:00.000Z',
          },
          window24h: {
            used: 120,
            remaining: 880,
            limit: 1000,
            resetAt: '2026-09-02T01:00:00.000Z',
          },
          week: {
            used: 120,
            remaining: 6880,
            limit: 7000,
            resetAt: '2026-09-07T01:00:00.000Z',
          },
          month: {
            used: 480,
            remaining: 20_520,
            limit: 21_000,
            resetAt: '2026-10-01T00:00:00.000Z',
          },
        },
      })),
    }));

    expect(output).toContain('Autohand plan');
    expect(output).toContain('Autohand Code Pro');
    expect(output).toContain('250 requests / 5 hours');
    expect(output).toContain('1K requests / 24 hours');
    expect(output).toContain('7K requests / week');
    expect(output).toContain('1K requests / minute');
    expect(output).toContain('500K uncached input tokens / minute');
    expect(output).toContain('80K output tokens / minute');
    expect(output).toContain('5-hour quota:');
    expect(output).toContain('12 used / 250');
    expect(output).toContain('24-hour quota:');
    expect(output).toContain('120 used / 1K');
    expect(output).toContain('Weekly quota:');
    expect(output).toContain('120 used / 7K');
    expect(output).toContain('Monthly quota:');
    expect(output).toContain('480 used / 21K');
    expect(output).toContain('Token activity');
  });

  it('renders the default daily token activity view from project sessions', async () => {
    const { usage } = await import('../../src/commands/usage.js');
    const ctx = makeContext();

    const output = await usage(ctx);

    expect(output).toContain('/usage daily');
    expect(output).toContain('Token activity');
    expect(output).toContain('last 12 months');
    expect(output).toContain('Lifetime');
    expect(output).toContain('200K');
    expect(output).toContain('Peak');
    expect(output).toContain('120K');
    expect(output).toContain('Streak');
    expect(output).toContain('Longest task');
    expect(output).toContain('Su');
    expect(output).toContain('Mo');
    expect(output).toContain('Less');
    expect(output).toContain('More');
    expect(output).toContain('daily · weekly · monthly');
    expect(output).not.toContain('Provider limits:');
    expect(ctx.sessionManager.listSessions).toHaveBeenCalledWith({ project: PROJECT_ROOT });
  });

  it('aligns daily month labels to the same calendar width as the weekday rows', async () => {
    const { usage } = await import('../../src/commands/usage.js');
    const output = stripAnsi(await usage(makeContext()));
    const lines = output.split('\n');
    const sundayIndex = lines.findIndex((line) => line.startsWith('Su  '));

    expect(sundayIndex).toBeGreaterThan(0);
    const monthHeader = lines[sundayIndex - 1] ?? '';
    const weekdayRows = lines.slice(sundayIndex, sundayIndex + 7);

    expect(weekdayRows).toHaveLength(7);
    expect(weekdayRows.every((line) => stringWidth(line) === stringWidth(monthHeader))).toBe(true);
  });

  it('keeps month labels readable when the daily range starts one week before a rollover', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-09-29T12:00:00.000Z'));
      const { usage } = await import('../../src/commands/usage.js');
      const output = stripAnsi(await usage(makeContext()));
      const lines = output.split('\n');
      const sundayIndex = lines.findIndex((line) => line.startsWith('Su  '));
      const monthHeader = lines[sundayIndex - 1] ?? '';
      const visibleMonthLabels = monthHeader.match(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/gu) ?? [];

      expect(monthHeader).not.toContain('SeOct');
      expect(visibleMonthLabels).toHaveLength(12);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps every month label whole on every day of the year', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { usage } = await import('../../src/commands/usage.js');
      for (let day = 0; day < 366; day += 1) {
        vi.setSystemTime(new Date(Date.UTC(2026, 0, 1 + day, 12)));
        const output = stripAnsi(await usage(makeContext()));
        const lines = output.split('\n');
        const sundayIndex = lines.findIndex(line => line.startsWith('Su  '));
        const monthHeader = lines[sundayIndex - 1] ?? '';
        const words = monthHeader.trim().split(/\s+/u);
        expect(words.every(word => /^(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$/u.test(word)), monthHeader).toBe(true);
        expect(words.length, monthHeader).toBeGreaterThanOrEqual(12);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders weekly when /usage weekly is requested', async () => {
    const { usage } = await import('../../src/commands/usage.js');

    const output = await usage(makeContext(), ['weekly']);

    expect(output).toContain('/usage weekly');
    expect(output).toContain('last 52 weeks');
    expect(output).toContain('daily · weekly · monthly');
  });

  it('renders monthly when /usage monthly is requested', async () => {
    const { usage } = await import('../../src/commands/usage.js');

    const output = await usage(makeContext(), ['monthly']);

    expect(output).toContain('/usage monthly');
    expect(output).toContain('last 12 months');
    expect(output).toContain('Mo');
    expect(output).toContain('daily · weekly · monthly');
  });

  it('renders the v2 usage dashboard when usage_v2 is enabled', async () => {
    const { usage } = await import('../../src/commands/usage.js');

    const output = await usage(makeContext({
      config: {
        configPath: '/tmp/autohand-config.json',
        provider: 'openai',
        openai: {
          apiKey: 'test-key',
          model: 'gpt-5.5',
          reasoningEffort: 'high',
          contextWindow: 258_000,
        },
        permissions: {
          mode: 'interactive',
        },
        auth: {
          token: 'test-token',
          user: {
            id: 'user-1',
            email: 'user@example.com',
            name: 'Test User',
          },
        },
        features: {
          usageV2: true,
          cliUsageV2: false,
        },
      },
      isFeatureEnabled: (key) => key === 'usage_v2',
    }));

    expect(output).toContain('Model:');
    expect(output).toContain('gpt-5.5 (reasoning high)');
    expect(output).toContain('Provider:');
    expect(output).toContain('openai');
    expect(output).toContain('Directory:');
    expect(output).toContain('/Users/test/project');
    expect(output).toContain('Permissions:');
    expect(output).toContain('Workspace (on-request)');
    expect(output).toContain('Account:');
    expect(output).toContain('Test User (user@example.com)');
    expect(output).toContain('Context window:');
    expect(output).toContain('90% left');
    expect(output).toContain('37.5K used / 258K');
    expect(output).toContain('Provider limits:');
    expect(output).toContain('not reported by provider');
  });

  it('uses the current config provider and model after a provider switch', async () => {
    const { usage } = await import('../../src/commands/usage.js');
    const output = await usage(makeContext({
      provider: 'openrouter',
      model: 'minimax/minimax-m2.5:free',
      config: {
        configPath: '/tmp/autohand-config.json',
        provider: 'openai',
        openai: {
          apiKey: 'test-key',
          model: 'gpt-5.5',
          reasoningEffort: 'high',
          contextWindow: 1_050_000,
        },
        features: {
          usageV2: true,
          cliUsageV2: false,
        },
      },
      getContextWindow: undefined,
      getTotalTokensUsed: () => 32_300,
      getContextPercentLeft: () => 97,
      isFeatureEnabled: (key) => key === 'usage_v2',
    }));

    expect(output).toContain('Model:');
    expect(output).toContain('gpt-5.5 (reasoning high)');
    expect(output).not.toContain('minimax/minimax-m2.5:free');
    expect(output).toContain('Provider:');
    expect(output).toContain('openai');
    expect(output).not.toContain('openrouter');
    expect(output).toContain('32.3K used / 1.1M');
  });

  it('prefers the runtime context window over configured values', async () => {
    const { usage } = await import('../../src/commands/usage.js');
    const output = await usage(makeContext({
      config: {
        configPath: '/tmp/autohand-config.json',
        provider: 'openai',
        openai: {
          apiKey: 'test-key',
          model: 'gpt-5.5',
          reasoningEffort: 'high',
          contextWindow: 258_000,
        },
        features: {
          usageV2: true,
          cliUsageV2: false,
        },
      },
      getContextWindow: () => 258_000,
      getTotalTokensUsed: () => 37_500,
      getContextPercentLeft: () => 90,
      isFeatureEnabled: (key) => key === 'usage_v2',
    }));

    expect(output).toContain('37.5K used / 258K');
  });

  it('uses a custom model context window when the runtime window is unavailable', async () => {
    const { usage } = await import('../../src/commands/usage.js');
    const output = await usage(makeContext({
      provider: 'custom:exo',
      model: 'qwen3-32b',
      config: {
        configPath: '/tmp/autohand-config.json',
        provider: 'custom:exo',
        customProviders: {
          exo: {
            id: 'exo',
            displayName: 'Exo',
            apiFormat: 'openai-compatible',
            baseUrl: 'http://localhost:52415/v1',
            apiKeyRequired: false,
            model: 'qwen3-32b',
            models: [{ id: 'qwen3-32b', contextWindow: 262_144 }],
          },
        },
        features: {
          usageV2: true,
          cliUsageV2: false,
        },
      },
      getContextWindow: undefined,
      getTotalTokensUsed: () => 32_300,
      getContextPercentLeft: () => 97,
      isFeatureEnabled: (key) => key === 'usage_v2',
    }));

    expect(output).toContain('32.3K used / 262.1K');
  });

  it('honors AUTOHAND_CONTEXT_WINDOW when the runtime window is unavailable', async () => {
    const { usage } = await import('../../src/commands/usage.js');
    const previous = process.env.AUTOHAND_CONTEXT_WINDOW;
    process.env.AUTOHAND_CONTEXT_WINDOW = '65536';
    try {
      const output = await usage(makeContext({
        getContextWindow: undefined,
        getTotalTokensUsed: () => 32_300,
        getContextPercentLeft: () => 97,
        isFeatureEnabled: (key) => key === 'usage_v2',
      }));

      expect(output).toContain('32.3K used / 65.5K');
    } finally {
      if (previous === undefined) {
        delete process.env.AUTOHAND_CONTEXT_WINDOW;
      } else {
        process.env.AUTOHAND_CONTEXT_WINDOW = previous;
      }
    }
  });

  it('stays hidden when both usage dashboards are disabled', async () => {
    const { usage } = await import('../../src/commands/usage.js');

    const output = await usage(makeContext({
      config: {
        configPath: '/tmp/autohand-config.json',
        provider: 'openai',
        features: {
          usageV2: false,
          cliUsageV2: false,
        },
      },
      isFeatureEnabled: () => false,
    }));

    expect(output).toBe('The /usage activity dashboard is behind cli_usage_v2. Run /experiments enable cli_usage_v2, then /usage again. No restart required.');
  });
});
