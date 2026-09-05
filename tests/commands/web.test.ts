import { describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { registerWebCommand } from '../../src/commands/web.js';

function setup(accountId?: string) {
  const deps = { loadAccount: vi.fn(async () => accountId), open: vi.fn(async () => {}), print: vi.fn() };
  const program = new Command().name('autohand');
  registerWebCommand(program, deps);
  return { program, deps };
}
describe('hosted Dev command', () => {
  it('opens the hosted app with configured account context', async () => {
    const { program, deps } = setup('personal_test');
    await program.parseAsync(['web'], { from: 'user' });
    expect(deps.open).toHaveBeenCalledWith('https://dev.autohand.ai/new?account=personal_test');
  });
  it('prints a safe URL without opening a browser when requested', async () => {
    const { program, deps } = setup('personal_default');
    await program.parseAsync(['web', '--no-open', '--account', 'team_selected'], { from: 'user' });
    expect(deps.print).toHaveBeenCalledWith('https://dev.autohand.ai/new?account=team_selected');
    expect(deps.loadAccount).not.toHaveBeenCalled();
    expect(deps.open).not.toHaveBeenCalled();
  });
  it('keeps a manual link available if browser opening fails', async () => {
    const { program, deps } = setup();
    deps.open.mockRejectedValueOnce(new Error('browser unavailable'));
    await program.parseAsync(['web'], { from: 'user' });
    expect(deps.print).toHaveBeenCalledWith('https://dev.autohand.ai/new');
    expect(deps.print).toHaveBeenCalledWith(expect.stringContaining('Open the link above'));
  });
  it('documents the independent hosted experience', () => {
    const { program } = setup();
    expect(program.commands[0].helpInformation()).toContain('--no-open');
    expect(program.commands[0].helpInformation()).toContain('--account');
    expect(program.helpInformation()).toContain('hosted developer chat');
  });
});
