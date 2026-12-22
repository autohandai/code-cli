import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const installer = readFileSync(
  join(import.meta.dirname, '..', 'install.ps1'),
  'utf8',
);
const ciWorkflow = readFileSync(
  join(import.meta.dirname, '..', '.github', 'workflows', 'ci.yml'),
  'utf8',
);

const windowsPowerShellTest = process.platform === 'win32' ? it : it.skip;

const installerWithoutEntrypoint = installer.replace(
  /\r?\n# Run installer\r?\nInstall-Autohand\s*$/u,
  '',
);

function resolvePowerShell(): string | null {
  if (process.platform === 'win32') {
    return 'powershell.exe';
  }

  const probe = spawnSync('pwsh', ['-NoLogo', '-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], {
    encoding: 'utf8',
  });

  return probe.status === 0 ? 'pwsh' : null;
}

const powerShellExecutable = resolvePowerShell();

// The pure PATH-decision helpers touch no Windows-only API, so they are exercised on any
// host that has PowerShell. Windows CI additionally runs the registry round-trip below.
const powerShellTest = powerShellExecutable ? it : it.skip;

function runPowerShellProbe(script: string): { stdout: string; stderr: string; status: number | null } {
  const probeDirectory = mkdtempSync(join(tmpdir(), 'autohand-install-probe-'));
  const probePath = join(probeDirectory, 'probe.ps1');
  writeFileSync(probePath, script);

  try {
    const result = spawnSync(
      powerShellExecutable as string,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', probePath],
      { encoding: 'utf8' },
    );

    return { stdout: result.stdout ?? '', stderr: result.stderr ?? '', status: result.status };
  } finally {
    rmSync(probeDirectory, { recursive: true, force: true });
  }
}

describe('Windows installer architecture detection', () => {
  powerShellTest('honors both Zit opt-outs before checking installed commands', () => {
    const result = runPowerShellProbe(`${installerWithoutEntrypoint}
function Get-Command { throw 'Zit must not be probed after opt-out' }
$script:NoZit = $true
$env:AUTOHAND_SKIP_ZIT_INSTALL = '0'
Install-Zit -InstallPath '.'
$script:NoZit = $false
$env:AUTOHAND_SKIP_ZIT_INSTALL = '1'
Install-Zit -InstallPath '.'
`);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.match(/Skipping Zit integration/g)).toHaveLength(2);
  });

  powerShellTest('keeps existing Zit and explains unavailable native Windows binaries', () => {
    const result = runPowerShellProbe(`${installerWithoutEntrypoint}
$script:NoZit = $false
$env:AUTOHAND_SKIP_ZIT_INSTALL = '0'
function Get-Command { param($Name, $ErrorAction) return 'zit' }
Install-Zit -InstallPath '.'
function Get-Command { param($Name, $ErrorAction) return $null }
function Test-Path { return $false }
Install-Zit -InstallPath '.'
`);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('Keeping existing Zit');
    expect(result.stdout).toContain('no native Windows release');
    expect(result.stdout).toContain('https://getzit.org');
  });

  powerShellTest('selects x64 only for a missing ARM64 release asset and preserves network errors', () => {
    const result = runPowerShellProbe(`${installerWithoutEntrypoint}
class ReleaseProbeException : System.Exception {
    [object] $Response
    ReleaseProbeException([int] $status) { $this.Response = [pscustomobject]@{ StatusCode = $status } }
}
$script:probeStatus = 200
$script:probeCount = 0
function Invoke-WebRequest {
    param($Uri, $Method, $TimeoutSec, [switch]$UseBasicParsing)
    if ($Method -ne 'Head') { throw 'Expected HEAD' }
    if ($Uri -notlike '*/v0.9.8/autohand-windows-arm64.zip') { throw "Wrong asset: $Uri" }
    $script:probeCount++
    if ($script:probeStatus -ne 200) { throw [ReleaseProbeException]::new($script:probeStatus) }
}
$native = Resolve-ReleaseArchitecture -Architecture 'windows-arm64' -TargetVersion '0.9.8'
$script:probeStatus = 404
$fallback = Resolve-ReleaseArchitecture -Architecture 'windows-arm64' -TargetVersion '0.9.8'
$existingX64 = Resolve-ReleaseArchitecture -Architecture 'windows-x64' -TargetVersion '0.9.8'
$errors = @()
foreach ($status in @(403, 503)) {
    $script:probeStatus = $status
    try { Resolve-ReleaseArchitecture -Architecture 'windows-arm64' -TargetVersion '0.9.8' | Out-Null }
    catch { $errors += [int]$_.Exception.Response.StatusCode }
}
@{ native=$native; fallback=$fallback; x64=$existingX64; errors=$errors; count=$script:probeCount } | ConvertTo-Json -Compress
`);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('No ARM64 build for v0.9.8 yet, installing x64 (runs under emulation)');
    expect(JSON.parse(result.stdout.trim().split(/\r?\n/u).at(-1)!)).toEqual({
      native: 'windows-arm64', fallback: 'windows-x64', x64: 'windows-x64', errors: [403, 503], count: 4,
    });
  });

  it('falls back to native Windows architecture signals when RuntimeInformation is empty', () => {
    expect(installer).toContain('$env:PROCESSOR_ARCHITEW6432');
    expect(installer).toContain('$env:PROCESSOR_ARCHITECTURE');
    expect(installer).toContain('"AMD64" { return "windows-x64" }');
    expect(installer).toContain('"ARM64" { return "windows-arm64" }');
    expect(installer).toContain('"windows-arm64" { return "autohand-windows-arm64.zip" }');
  });

  it('makes an undetectable architecture actionable', () => {
    expect(installer).toContain(
      'Autohand currently supports 64-bit Windows on x64 and ARM64.',
    );
    expect(installer).toContain('RuntimeInformation.OSArchitecture=');
    expect(installer).toContain('PROCESSOR_ARCHITEW6432=');
    expect(installer).toContain('PROCESSOR_ARCHITECTURE=');
  });

  windowsPowerShellTest(
    'resolves x64 fallbacks and reports unknown signals in Windows PowerShell',
    () => {
      const probeDirectory = mkdtempSync(join(tmpdir(), 'autohand-install-arch-'));
      const probePath = join(probeDirectory, 'architecture-probe.ps1');

      writeFileSync(
        probePath,
        `${installerWithoutEntrypoint}
$results = @(
    Get-Architecture -RuntimeArchitecture $null -ProcessorArchitectureW6432 "AMD64" -ProcessorArchitecture "x86"
    Get-Architecture -RuntimeArchitecture $null -ProcessorArchitectureW6432 $null -ProcessorArchitecture "AMD64"
    Get-Architecture -RuntimeArchitecture "X64" -ProcessorArchitectureW6432 $null -ProcessorArchitecture $null
    Get-Architecture -RuntimeArchitecture "Arm64" -ProcessorArchitectureW6432 $null -ProcessorArchitecture $null
    Get-Architecture -RuntimeArchitecture $null -ProcessorArchitectureW6432 "ARM64" -ProcessorArchitecture "x86"
)
$results | Write-Output
try {
    Get-Architecture -RuntimeArchitecture $null -ProcessorArchitectureW6432 $null -ProcessorArchitecture "x86"
}
catch {
    Write-Output "ERROR:$($_.Exception.Message)"
}
`,
      );

      try {
        const result = spawnSync(
          'powershell.exe',
          ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', probePath],
          { encoding: 'utf8' },
        );

        expect(result.stderr).toBe('');
        expect(result.status).toBe(0);
        expect(result.stdout.trim().split(/\r?\n/u)).toEqual([
          'windows-x64',
          'windows-x64',
          'windows-x64',
          'windows-arm64',
          'windows-arm64',
          'ERROR:Unsupported CPU architecture. RuntimeInformation.OSArchitecture=<empty>; PROCESSOR_ARCHITEW6432=<empty>; PROCESSOR_ARCHITECTURE=x86. Autohand currently supports 64-bit Windows on x64 and ARM64. Please include this message when contacting support at https://autohand.ai/support.',
        ]);
      } finally {
        rmSync(probeDirectory, { recursive: true, force: true });
      }
    },
  );

  it('runs the architecture probe in the Windows CI matrix', () => {
    expect(ciWorkflow).toContain('bun run test:regressions tests/windowsInstaller.spec.ts');
  });
});

describe('Windows installer user PATH safety', () => {
  it('never hands the user a PATH write that depends on a separately typed variable', () => {
    // The reported data loss: users ran only the SetEnvironmentVariable line, PowerShell
    // expanded the undefined $userPath to an empty string, and HKCU\Environment\PATH was
    // replaced by a single entry.
    expect(installer).not.toContain(
      "$userPath = [Environment]::GetEnvironmentVariable('PATH', 'User')",
    );
    expect(installer).not.toContain('`$userPath;$installPath`');
  });

  it('never uses setx, which silently truncates PATH at 1024 characters', () => {
    const executableLines = installer
      .split(/\r?\n/u)
      .filter((line) => !line.trimStart().startsWith('#'))
      .join('\n');

    expect(executableLines).not.toMatch(/\bsetx\b/iu);
  });

  it('updates the user PATH itself instead of delegating it to a copy-paste recipe', () => {
    expect(installer).toContain('function Add-AutohandToUserPath');
    expect(installer).toContain('function Get-UpdatedUserPath');
    expect(installer).toContain('Add-AutohandToUserPath -InstallPath $installPath');
  });

  it('reads the raw registry value so %VAR% tokens survive the round trip', () => {
    // [Environment]::GetEnvironmentVariable('PATH','User') expands REG_EXPAND_SZ values;
    // writing that back bakes %LOCALAPPDATA%\Microsoft\WindowsApps into a literal path.
    expect(installer).toContain('DoNotExpandEnvironmentNames');
    expect(installer).toContain('GetValueKind');
    expect(installer).toContain('[Microsoft.Win32.RegistryValueKind]::ExpandString');
  });

  it('refuses to write a PATH that is shorter than the one it read', () => {
    expect(installer).toContain('function Save-UserPathBackup');
    expect(installer).toContain('would shorten your user PATH');
  });

  it('keeps the manual fallback guarded so it cannot wipe PATH either', () => {
    expect(installer).toContain('if ($existing)');
  });

  powerShellTest('appends to a realistic user PATH without disturbing existing entries', () => {
    const install = 'C:\\Users\\dev\\AppData\\Local\\autohand';
    const current =
      '%USERPROFILE%\\AppData\\Local\\Microsoft\\WindowsApps;C:\\Python312\\Scripts\\;C:\\Python312\\;C:\\tools\\rclone';

    const result = runPowerShellProbe(`${installerWithoutEntrypoint}
function Probe {
    param($Current, [string]$Install)
    $result = Get-UpdatedUserPath -CurrentPath $Current -InstallPath $Install
    if ($null -eq $result) { return "<unchanged>" }
    return $result
}

Write-Output (Probe -Current '${current}' -Install '${install}')
`);

    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(`${current};${install}`);
  });

  powerShellTest('recognises entries that are already present in every spelling', () => {
    const install = 'C:\\Users\\dev\\AppData\\Local\\autohand';

    const result = runPowerShellProbe(`${installerWithoutEntrypoint}
function Probe {
    param($Current, [string]$Install)
    $result = Get-UpdatedUserPath -CurrentPath $Current -InstallPath $Install
    if ($null -eq $result) { return "<unchanged>" }
    return $result
}

Write-Output (Probe -Current 'C:\\a;${install};C:\\b' -Install '${install}')
Write-Output (Probe -Current 'C:\\a;c:\\users\\dev\\appdata\\local\\AUTOHAND\\;C:\\b' -Install '${install}')
Write-Output (Probe -Current 'C:\\a;"${install}";C:\\b' -Install '${install}')
Write-Output (Probe -Current 'C:\\a; ${install} ;C:\\b' -Install '${install}')
Write-Output (Probe -Current 'C:\\a;"C:\\tools;team\\autohand";C:\\b' -Install 'C:\\tools;team\\autohand')
`);

    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split(/\r?\n/u)).toEqual([
      '<unchanged>',
      '<unchanged>',
      '<unchanged>',
      '<unchanged>',
      '<unchanged>',
    ]);
  });

  powerShellTest('keeps quoted semicolons inside a PATH entry', () => {
    const current = 'C:\\a;"C:\\tools;beta";C:\\b';
    const result = runPowerShellProbe(`${installerWithoutEntrypoint}
$existing = Get-UpdatedUserPath -CurrentPath '${current}' -InstallPath 'C:\\tools;beta'
if ($null -eq $existing) { Write-Output '<unchanged>' } else { Write-Output $existing }
Write-Output (Get-UpdatedUserPath -CurrentPath '${current}' -InstallPath 'beta')
`);

    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split(/\r?\n/u)).toEqual(['<unchanged>', `${current};beta`]);
  });

  powerShellTest('handles empty, missing and malformed PATH values without producing a wipe', () => {
    const install = 'C:\\Users\\dev\\AppData\\Local\\autohand';

    const result = runPowerShellProbe(`${installerWithoutEntrypoint}
function Probe {
    param($Current, [string]$Install)
    $result = Get-UpdatedUserPath -CurrentPath $Current -InstallPath $Install
    if ($null -eq $result) { return "<unchanged>" }
    return $result
}

Write-Output (Probe -Current '' -Install '${install}')
Write-Output (Probe -Current $null -Install '${install}')
Write-Output (Probe -Current 'C:\\a;' -Install '${install}')
Write-Output (Probe -Current 'C:\\a' -Install '${install}\\')
`);

    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split(/\r?\n/u)).toEqual([
      install,
      install,
      `C:\\a;${install}`,
      `C:\\a;${install}`,
    ]);
  });

  powerShellTest('matches PATH entries literally rather than as wildcards or substrings', () => {
    const result = runPowerShellProbe(`${installerWithoutEntrypoint}
function Probe {
    param($Current, [string]$Install)
    $result = Get-UpdatedUserPath -CurrentPath $Current -InstallPath $Install
    if ($null -eq $result) { return "<unchanged>" }
    return $result
}

Write-Output (Probe -Current 'C:\\a;C:\\b' -Install 'C:\\Users\\d[e]v\\autohand')
Write-Output (Probe -Current 'C:\\Users\\dev\\AppData\\Local\\autohand-old' -Install 'C:\\Users\\dev\\AppData\\Local\\autohand')
`);

    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split(/\r?\n/u)).toEqual([
      'C:\\a;C:\\b;C:\\Users\\d[e]v\\autohand',
      'C:\\Users\\dev\\AppData\\Local\\autohand-old;C:\\Users\\dev\\AppData\\Local\\autohand',
    ]);
  });

  powerShellTest('never returns a PATH that drops the value it was given', () => {
    const install = 'C:\\Users\\dev\\AppData\\Local\\autohand';
    const currents = [
      '%LOCALAPPDATA%\\Microsoft\\WindowsApps',
      'C:\\a;C:\\b;C:\\c',
      'C:\\a;',
      'C:\\Program Files\\Git\\cmd;C:\\tools\\restic',
    ];

    const probes = currents
      .map((current) => `Write-Output (Probe -Current '${current}' -Install '${install}')`)
      .join('\n');

    const result = runPowerShellProbe(`${installerWithoutEntrypoint}
function Probe {
    param($Current, [string]$Install)
    $result = Get-UpdatedUserPath -CurrentPath $Current -InstallPath $Install
    if ($null -eq $result) { return "<unchanged>" }
    return $result
}

${probes}
`);

    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);

    const lines = result.stdout.trim().split(/\r?\n/u);
    expect(lines).toHaveLength(currents.length);
    lines.forEach((line, index) => {
      const current = currents[index] as string;
      expect(line.startsWith(current)).toBe(true);
      expect(line.length).toBeGreaterThanOrEqual(current.length);
    });
  });

  powerShellTest('backs up the exact PATH text without an encoding prefix', () => {
    const backupDirectory = mkdtempSync(join(tmpdir(), 'autohand-path-backup-text-'));
    const seeded = '%LOCALAPPDATA%\\Microsoft\\WindowsApps;C:\\tools\\restic';
    try {
      const result = runPowerShellProbe(`${installerWithoutEntrypoint}
Write-Output (Save-UserPathBackup -Value '${seeded}' -BackupDirectory '${backupDirectory}')
`);
      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
      expect(readFileSync(result.stdout.trim(), 'utf8')).toBe(seeded);
    } finally {
      rmSync(backupDirectory, { recursive: true, force: true });
    }
  });

  powerShellTest('fails closed without writing when the existing PATH cannot be read', () => {
    // A missing key is a valid empty PATH on Windows. Simulate an actual read
    // failure explicitly so every platform exercises the fail-closed branch.
    const result = runPowerShellProbe(`${installerWithoutEntrypoint}
$script:writeAttempts = 0
function Get-RawUserPath {
    param($SubKeyName)
    throw "fixture registry read failure"
}
function Set-RawUserPath {
    param($Value, $Kind, $SubKeyName)
    $script:writeAttempts++
}

Add-AutohandToUserPath -InstallPath 'C:\\Users\\dev\\AppData\\Local\\autohand' -SubKeyName 'Software\\Autohand\\DoesNotExist'
Write-Output "writeAttempts=$script:writeAttempts"
`);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Could not read your user PATH');
    expect(result.stdout).toContain('Add Autohand to your PATH manually');
    expect(result.stdout).toContain('if ($existing)');
    expect(result.stdout).toContain('writeAttempts=0');
  });

  windowsPowerShellTest(
    'appends once, backs up the previous value, and is idempotent on a second run',
    () => {
      const subKey = 'Software\\AutohandInstallerTest\\Orchestration';
      const install = 'C:\\Users\\dev\\AppData\\Local\\autohand';
      const seeded = '%LOCALAPPDATA%\\Microsoft\\WindowsApps;C:\\Python312;C:\\tools\\restic';
      const backupDirectory = mkdtempSync(join(tmpdir(), 'autohand-path-backup-'));

      try {
        const result = runPowerShellProbe(`${installerWithoutEntrypoint}
$subKey = '${subKey}'
$seedKey = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($subKey)
$seedKey.SetValue('PATH', '${seeded}', [Microsoft.Win32.RegistryValueKind]::ExpandString)
$seedKey.Dispose()

try {
    Add-AutohandToUserPath -InstallPath '${install}' -BackupDirectory '${backupDirectory}' -SubKeyName $subKey
    Add-AutohandToUserPath -InstallPath '${install}' -BackupDirectory '${backupDirectory}' -SubKeyName $subKey

    $final = Get-RawUserPath -SubKeyName $subKey
    Write-Output "VALUE=$($final.Value)"
    Write-Output "KIND=$($final.Kind)"
    Write-Output "BACKUPS=$((Get-ChildItem -LiteralPath '${backupDirectory}' -Filter 'user-path-backup-*.txt').Count)"
}
finally {
    [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree('Software\\AutohandInstallerTest', $false)
}
`);

        expect(result.status).toBe(0);
        expect(result.stdout).toContain(`VALUE=${seeded};${install}`);
        expect(result.stdout).toContain('KIND=ExpandString');
        expect(result.stdout).toContain('BACKUPS=1');
        expect(result.stdout).toContain('is already on your user PATH');

        const backups = readdirSync(backupDirectory).filter((name) =>
          name.startsWith('user-path-backup-'),
        );
        expect(backups).toHaveLength(1);
        expect(readFileSync(join(backupDirectory, backups[0] as string), 'utf8')).toBe(seeded);
      } finally {
        rmSync(backupDirectory, { recursive: true, force: true });
      }
    },
  );

  windowsPowerShellTest(
    'round-trips a REG_EXPAND_SZ PATH through the registry without expanding or downgrading it',
    () => {
      const subKey = 'Software\\AutohandInstallerTest\\RoundTrip';
      const install = 'C:\\Users\\dev\\AppData\\Local\\autohand';
      const seeded = '%LOCALAPPDATA%\\Microsoft\\WindowsApps;C:\\Python312';

      const result = runPowerShellProbe(`${installerWithoutEntrypoint}
$subKey = '${subKey}'
$seedKey = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($subKey)
$seedKey.SetValue('PATH', '${seeded}', [Microsoft.Win32.RegistryValueKind]::ExpandString)
$seedKey.Dispose()

try {
    $before = Get-RawUserPath -SubKeyName $subKey
    Write-Output $before.Value
    Write-Output $before.Kind

    $updated = Get-UpdatedUserPath -CurrentPath $before.Value -InstallPath '${install}'
    Set-RawUserPath -Value $updated -Kind $before.Kind -SubKeyName $subKey

    $after = Get-RawUserPath -SubKeyName $subKey
    Write-Output $after.Value
    Write-Output $after.Kind
}
finally {
    [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree('Software\\AutohandInstallerTest', $false)
}
`);

      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
      expect(result.stdout.trim().split(/\r?\n/u)).toEqual([
        seeded,
        'ExpandString',
        `${seeded};${install}`,
        'ExpandString',
      ]);
    },
  );
});

describe('Windows installer binary replacement', () => {
  // `autohand update` runs this script from inside a running autohand.exe.
  // Windows refuses to overwrite or delete a running executable but lets it be
  // renamed, so the installer must move the old binary aside and rename the
  // new one into place instead of copying over it.
  it('never copies over the installed executable in place', () => {
    expect(installer).toContain('function Install-BinaryFile');
    expect(installer).toContain('Install-BinaryFile -Source $extractedAutohand -Destination $binaryPath');
    expect(installer).not.toContain('Copy-Item -Path $extractedAutohand -Destination $binaryPath');
  });

  it('installs ahtraces when bundled without rejecting pre-ahtraces release archives', () => {
    expect(installer).toContain('if ($extractedAhtraces) {');
    expect(installer).toContain('Install-BinaryFile -Source $extractedAhtraces -Destination $tracesBinaryPath');
    expect(installer).toContain('elseif (Test-Path -LiteralPath $tracesBinaryPath) {');
    expect(installer).not.toContain('throw "Bundle does not contain ahtraces.exe"');
    expect(installer).toContain('Agent traces stay off until you choose during onboarding.');
    expect(installer).toContain('autohand --traces-on');
    expect(installer).toContain('ahtraces off');
  });

  function seedReplacement(): {
    directory: string;
    destination: string;
    source: string;
    cleanup: () => void;
  } {
    const directory = mkdtempSync(join(tmpdir(), 'autohand-install-replace-'));
    const destination = join(directory, 'autohand.exe');
    const source = join(directory, 'staging', 'autohand.exe');
    mkdirSync(join(directory, 'staging'));
    writeFileSync(destination, 'old binary');
    writeFileSync(source, 'new binary');
    return { directory, destination, source, cleanup: () => rmSync(directory, { recursive: true, force: true }) };
  }

  powerShellTest('swaps a fresh file into place and leaves no retired or staged copies behind', () => {
    const { directory, destination, source, cleanup } = seedReplacement();
    try {
      writeFileSync(`${destination}.old`, 'stale retired copy from an earlier update');

      const result = runPowerShellProbe(`${installerWithoutEntrypoint}
Install-BinaryFile -Source '${source}' -Destination '${destination}'
Write-Output "installed=$([System.IO.File]::ReadAllText('${destination}'))"
`);

      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('installed=new binary');
      expect(readdirSync(directory).sort()).toEqual(['autohand.exe', 'staging']);
    } finally {
      cleanup();
    }
  });

  powerShellTest('restores the previous binary when the new one cannot be moved into place', () => {
    const { destination, source, cleanup } = seedReplacement();
    try {
      const result = runPowerShellProbe(`${installerWithoutEntrypoint}
function Move-Item {
    param([string]$LiteralPath, [string]$Destination, [switch]$Force)
    if ($LiteralPath -like '*.new') { throw 'fixture rename failure' }
    Microsoft.PowerShell.Management\\Move-Item -LiteralPath $LiteralPath -Destination $Destination -Force:$Force
}
try {
    Install-BinaryFile -Source '${source}' -Destination '${destination}'
    Write-Output 'unexpected success'
}
catch {
    Write-Output "ERROR:$($_.Exception.Message)"
}
Write-Output "installed=$([System.IO.File]::ReadAllText('${destination}'))"
`);

      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('ERROR:fixture rename failure');
      expect(result.stdout).toContain('installed=old binary');
    } finally {
      cleanup();
    }
  });

  windowsPowerShellTest('replaces an executable that is still running', () => {
    const { directory, destination, source, cleanup } = seedReplacement();
    try {
      const result = runPowerShellProbe(`${installerWithoutEntrypoint}
Copy-Item -LiteralPath "$env:SystemRoot\\System32\\ping.exe" -Destination '${destination}' -Force
$running = Start-Process -FilePath '${destination}' -ArgumentList '-n', '30', '127.0.0.1' -PassThru -WindowStyle Hidden
try {
    Start-Sleep -Seconds 1
    Install-BinaryFile -Source '${source}' -Destination '${destination}'
    Write-Output "installed=$([System.IO.File]::ReadAllText('${destination}'))"
    Write-Output "stillRunning=$(-not $running.HasExited)"
}
finally {
    Stop-Process -Id $running.Id -Force -ErrorAction SilentlyContinue
    $running.WaitForExit()
}
`);

      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('installed=new binary');
      expect(result.stdout).toContain('stillRunning=True');
      expect(readdirSync(directory)).toContain('autohand.exe');
    } finally {
      cleanup();
    }
  });
});

describe('Windows installer first run', () => {
  function seedFixtureBinary(): { fixture: string; log: string; cleanup: () => void } {
    const directory = mkdtempSync(join(tmpdir(), 'autohand-install-first-run-'));
    const fixture = join(directory, 'fixture.ps1');
    const log = join(directory, 'launch.log');
    writeFileSync(fixture, `Set-Content -LiteralPath '${log}' -Value ($args -join ' ')\n`);
    return { fixture, log, cleanup: () => rmSync(directory, { recursive: true, force: true }) };
  }

  powerShellTest('starts the installed binary with the approved orientation prompt when the first run is accepted', () => {
    const { fixture, log, cleanup } = seedFixtureBinary();
    try {
      const result = runPowerShellProbe(`${installerWithoutEntrypoint}
Write-Output (Start-FirstRun -BinaryPath '${fixture}' -Answer 'yes')
`);

      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('True');
      expect(readFileSync(log, 'utf8').trim()).toBe('What can you do in this folder? Give me 3 quick ideas.');
    } finally {
      cleanup();
    }
  });

  powerShellTest('does not start the binary when declined, unattended, or inside a running Autohand', () => {
    const { fixture, log, cleanup } = seedFixtureBinary();
    try {
      // The probe runs -NonInteractive with redirected input: an unattended
      // install must finish without a prompt, and Read-Host would fail loudly.
      const result = runPowerShellProbe(`${installerWithoutEntrypoint}
Write-Output (Start-FirstRun -BinaryPath '${fixture}' -Answer 'no')
Write-Output (Start-FirstRun -BinaryPath '${fixture}' -Answer '')
$env:AUTOHAND_CLI = '1'
Write-Output (Start-FirstRun -BinaryPath '${fixture}' -Answer $null)
`);

      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
      expect(result.stdout.trim().split(/\r?\n/u)).toEqual(['False', 'False', 'False']);
      expect(readdirSync(join(log, '..'))).not.toContain('launch.log');
    } finally {
      cleanup();
    }
  });
});

describe('optional computer use installation', () => {
  powerShellTest('warns and keeps the CLI usable when a supported companion installation fails', () => {
    const result = runPowerShellProbe([
      installerWithoutEntrypoint,
      'function Invoke-FailedComputerInstall {',
      '  if ($args[0] -eq "--help") {',
      '    Write-Output "  computer [options]  Install Computer control"',
      '    $global:LASTEXITCODE = 0',
      '    return',
      '  }',
      '  Write-Output ($args -join " ")',
      '  $global:LASTEXITCODE = 7',
      '}',
      '$env:AUTOHAND_SKIP_COMPUTER_CONTROL_INSTALL = "0"',
      'Install-ComputerControl -BinaryPath "Invoke-FailedComputerInstall"',
      'Write-Output "INSTALLER_CONTINUED"',
    ].join('\n'));
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('computer install --non-interactive');
    expect(result.stdout).toContain('Optional Computer control could not be installed');
    expect(result.stdout).toContain('autohand computer install');
    expect(result.stdout).toContain('INSTALLER_CONTINUED');
    expect(result.stdout).not.toContain('Autohand Computer Use is ready');
  });

  powerShellTest('skips the companion when the installed CLI does not advertise computer control', () => {
    const result = runPowerShellProbe([
      installerWithoutEntrypoint,
      'function Invoke-LegacyCli {',
      '  if ($args[0] -ne "--help") { throw "Unsupported computer command was invoked" }',
      '  Write-Output "  login  Sign in"',
      '  $global:LASTEXITCODE = 0',
      '}',
      '$env:AUTOHAND_SKIP_COMPUTER_CONTROL_INSTALL = "0"',
      'Install-ComputerControl -BinaryPath "Invoke-LegacyCli"',
      'Write-Output "INSTALLER_CONTINUED"',
    ].join('\n'));
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('Computer control arrives in the next release');
    expect(result.stdout).toContain('INSTALLER_CONTINUED');
    expect(result.stdout).not.toContain('could not be installed');
  });
});


describe('fresh alpha profile', () => {
  it('offers an explicit fresh alpha install and forces companion replacement', () => {
    expect(installer).toContain('[switch]$Fresh');
    expect(installer).toContain('Prepare-FreshAlphaProfile -InstallPath $installPath');
    expect(installer).toContain('$computerArguments += "--force"');
  });
  powerShellTest('creates a new empty profile per install and retains earlier state', () => {
    const root = mkdtempSync(join(tmpdir(), 'autohand-fresh-windows-'));
    try {
      const result = runPowerShellProbe(`${installerWithoutEntrypoint}
$env:USERPROFILE = '${root.replaceAll("'", "''")}'
$normal = Join-Path $env:USERPROFILE '.autohand'
New-Item -ItemType Directory -Path $normal | Out-Null
Set-Content (Join-Path $normal 'config.json') 'normal sentinel'
$install = Join-Path $env:USERPROFILE 'bin'
New-Item -ItemType Directory -Path $install | Out-Null
Prepare-FreshAlphaProfile -InstallPath $install
$first = (Get-Content (Join-Path $install 'autohand-alpha.profile') -Raw).Trim()
Set-Content (Join-Path $first 'session') 'previous run'
Prepare-FreshAlphaProfile -InstallPath $install
$second = (Get-Content (Join-Path $install 'autohand-alpha.profile') -Raw).Trim()
Write-Output ('DIFFERENT=' + ($first -ne $second))
Write-Output ('EMPTY=' + (@(Get-ChildItem $second).Count -eq 0))
Write-Output ('RETAINED=' + (Test-Path (Join-Path $first 'session')))
Write-Output ('LAUNCHER=' + (Test-Path (Join-Path $install 'autohand-alpha.cmd')))
Write-Output ('RESET=' + (-not (Test-Path (Join-Path $normal 'config.json'))))
$backups = @(Get-ChildItem $env:USERPROFILE -Directory -Force | Where-Object Name -Like '.autohand.backup.*')
Write-Output ('BACKUPS=' + $backups.Count)
Write-Output ('BACKUP_CONTENT=' + ((Get-Content (Join-Path $backups[0].FullName 'profile/config.json') -ErrorAction SilentlyContinue) + (Get-Content (Join-Path $backups[1].FullName 'profile/config.json') -ErrorAction SilentlyContinue)))

`);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('DIFFERENT=True');
      expect(result.stdout).toContain('EMPTY=True');
      expect(result.stdout).toContain('RETAINED=True');
      expect(result.stdout).toContain('LAUNCHER=True');
      expect(result.stdout).toContain('RESET=True');
      expect(result.stdout).toContain('BACKUPS=2');
      expect(result.stdout).toContain('BACKUP_CONTENT=normal sentinel');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
