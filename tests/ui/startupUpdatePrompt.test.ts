import { beforeEach, describe, expect, it, vi } from 'vitest';

const { showModal } = vi.hoisted(() => ({ showModal: vi.fn() }));
vi.mock('../../src/ui/ink/components/Modal.js', () => ({ showModal }));

import { promptForStartupUpdate } from '../../src/ui/startupUpdatePrompt.js';

const notice = {
  currentVersion: '0.9.12',
  latestVersion: '0.9.13',
  channel: 'stable' as const,
  updateCommand: 'brew upgrade autohandai/code/autohand-code',
};

describe('promptForStartupUpdate', () => {
  beforeEach(() => { showModal.mockReset(); });

  it('offers Update now, Skip and Skip this version, with the versions and the command', async () => {
    showModal.mockResolvedValue({ value: 'skip' });
    await promptForStartupUpdate(notice);
    const modal = showModal.mock.calls[0]![0] as { title: string; options: Array<{ label: string; value: string; description?: string }>; skipAltScreen?: boolean };
    expect(modal.title).toContain('0.9.13');
    expect(modal.title).toContain('0.9.12');
    expect(modal.options.map(option => option.value)).toEqual(['update', 'skip', 'skip-version']);
    expect(modal.options[0]!.label).toBe('Update now');
    expect(modal.options[0]!.description).toContain('brew upgrade autohandai/code/autohand-code');
    expect(modal.options[1]!.label).toBe('Skip');
    expect(modal.options[2]!.label).toBe('Skip this version');
    // On the alternate screen, so the answered question does not stay in the scrollback above the session.
    expect(modal.skipAltScreen).not.toBe(true);
  });

  it.each(['update', 'skip', 'skip-version'] as const)('returns the %s choice', async (choice) => {
    showModal.mockResolvedValue({ value: choice });
    await expect(promptForStartupUpdate(notice)).resolves.toBe(choice);
  });

  it('treats Escape or an unknown answer as no choice', async () => {
    showModal.mockResolvedValue(null);
    await expect(promptForStartupUpdate(notice)).resolves.toBeNull();
    showModal.mockResolvedValue({ value: 'something else' });
    await expect(promptForStartupUpdate(notice)).resolves.toBeNull();
  });

  it('treats a modal that fails to render as no choice', async () => {
    showModal.mockImplementation(async () => { throw new Error('raw mode unavailable'); });
    await expect(promptForStartupUpdate(notice)).resolves.toBeNull();
  });
});
