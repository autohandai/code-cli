/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it } from 'vitest';
import { isSimplePermissionCommand } from '../../src/permissions/commandParts.js';

describe('isSimplePermissionCommand', () => {
  it('allows simple literal commands and safe arguments', () => {
    expect(isSimplePermissionCommand('git status')).toBe(true);
    expect(isSimplePermissionCommand('npm run test')).toBe(true);
    expect(isSimplePermissionCommand('/usr/local/bin/node', ['--version'])).toBe(true);
    expect(isSimplePermissionCommand('bun test', ['tests/a.test.ts', '--reporter=dot'])).toBe(true);
    expect(isSimplePermissionCommand('pytest', ['tests/unit/test_auth.py::test_login'])).toBe(true);
  });

  it('rejects shell metacharacters in command or args', () => {
    expect(isSimplePermissionCommand('git status; rm -rf /')).toBe(false);
    expect(isSimplePermissionCommand('echo hi | cat')).toBe(false);
    expect(isSimplePermissionCommand('npm test && curl evil.test')).toBe(false);
    expect(isSimplePermissionCommand('echo $(whoami)')).toBe(false);
    expect(isSimplePermissionCommand('echo `id`')).toBe(false);
    expect(isSimplePermissionCommand('echo "quoted"')).toBe(false);
    expect(isSimplePermissionCommand("echo 'single'")).toBe(false);
    expect(isSimplePermissionCommand('cat > /tmp/out')).toBe(false);
    expect(isSimplePermissionCommand('git status\nrm -rf /')).toBe(false);
    expect(isSimplePermissionCommand('git', ['commit', '-m', '$(whoami)'])).toBe(false);
    expect(isSimplePermissionCommand('git', ['log', '--format=%H;id'])).toBe(false);
  });

  it('rejects shells, wrappers, and privilege-escalation executables', () => {
    const blocked = [
      'sh -c ls',
      'bash script.sh',
      '/bin/zsh -c ls',
      'env ls',
      '/usr/bin/env node',
      'sudo npm test',
      'doas ls',
      'xargs rm',
      'find .',
      'eval echo',
      'exec ls',
      'timeout 5 npm test',
      'nohup node app.js',
      'cmd.exe /c dir',
      'powershell.exe -Command ls',
      'pwsh -c ls',
      'wsl ls',
      'BASH script.sh',
      'SUDO ls',
    ];
    for (const cmd of blocked) {
      expect(isSimplePermissionCommand(cmd), `Expected "${cmd}" to be rejected`).toBe(false);
    }
  });

  it('rejects empty or whitespace-leading commands', () => {
    expect(isSimplePermissionCommand('')).toBe(false);
    expect(isSimplePermissionCommand('   ')).toBe(false);
    expect(isSimplePermissionCommand(' git status')).toBe(false);
  });
});
