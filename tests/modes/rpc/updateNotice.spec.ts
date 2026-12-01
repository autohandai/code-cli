import { describe, expect, it, vi } from 'vitest';
import { announceRpcUpdate } from '../../../src/modes/rpc/updateNotice.js';
import { RPC_NOTIFICATIONS } from '../../../src/modes/rpc/types.js';

const notice = {
  currentVersion: '0.9.12',
  latestVersion: '0.9.13',
  channel: 'stable' as const,
  updateCommand: 'npm install -g autohand-cli@latest',
};

describe('announceRpcUpdate', () => {
  it('sends autohand.updateAvailable with the notice', async () => {
    const write = vi.fn();
    const resolve = vi.fn(async () => notice);
    await announceRpcUpdate({ currentVersion: '0.9.12', checkForUpdates: true, offline: false, isClosed: () => false, write, resolve });
    expect(RPC_NOTIFICATIONS.UPDATE_AVAILABLE).toBe('autohand.updateAvailable');
    expect(write).toHaveBeenCalledWith('autohand.updateAvailable', notice);
    expect(resolve).toHaveBeenCalledWith('0.9.12', { checkForUpdates: true, offline: false });
  });

  it('sends nothing when current, failing or after the connection closed', async () => {
    const write = vi.fn();
    await announceRpcUpdate({ currentVersion: '0.9.12', isClosed: () => false, write, resolve: async () => null });
    await announceRpcUpdate({ currentVersion: '0.9.12', isClosed: () => true, write, resolve: async () => notice });
    await announceRpcUpdate({ currentVersion: '0.9.12', isClosed: () => false, write, resolve: async () => { throw new Error('down'); } });
    expect(write).not.toHaveBeenCalled();
  });
});
