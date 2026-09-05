import { describe, expect, it } from 'vitest';
import { expectCleanExit, launchBuiltAutohand, waitForExit } from './helpers/autohandTuistory.js';

describe('hosted Dev entry from the built CLI', () => {
  it('prints the requested account URL without starting the interactive agent', async () => {
    const session = await launchBuiltAutohand(['web', '--no-open', '--account', 'team_dev_probe'], { waitForDataTimeout: 15_000 });
    try {
      await session.waitForText('https://dev.autohand.ai/new?account=team_dev_probe', { timeout: 10_000 });
      await waitForExit(session);
      expectCleanExit(session);
      expect(session.readAll()).not.toContain('API key');
    } finally { session.close(); }
  });
  it('renders hosted chat help through the actual terminal entrypoint', async () => {
    const session = await launchBuiltAutohand(['web', '--help'], { waitForDataTimeout: 15_000 });
    try {
      await session.waitForText('--no-open', { timeout: 10_000 });
      expect(session.readAll()).toContain('--account');
      await waitForExit(session);
      expectCleanExit(session);
    } finally { session.close(); }
  });
});
