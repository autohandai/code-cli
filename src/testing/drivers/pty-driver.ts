import { spawn, type IDisposable, type IPty } from 'node-pty';
import { stripVTControlCharacters } from 'node:util';

export class PtyDriver {
  private terminal?: IPty;
  private dataListener?: IDisposable;
  private output = '';

  launch(command: string, args: string[], options: { cwd?: string; cols?: number; rows?: number; env?: NodeJS.ProcessEnv } = {}): void {
    // Dispose any active terminal and listener before launching a new session.
    this.close();
    // A relaunched driver must not match text from the previous session's screen.
    this.output = '';
    this.terminal = spawn(command, args, {
      name: 'xterm-256color', cwd: options.cwd ?? process.cwd(),
      cols: options.cols ?? 120, rows: options.rows ?? 32,
      env: { ...process.env, CI: 'false', FORCE_COLOR: '0', TERM: 'xterm-256color', ...options.env },
    });
    this.dataListener = this.terminal.onData(data => { this.output += data; });
  }

  type(text: string): void { this.terminal?.write(text); }
  enter(): void { this.type('\r'); }
  up(): void { this.type('\x1b[A'); }
  down(): void { this.type('\x1b[B'); }
  ctrlC(): void { this.type('\x03'); }
  resize(cols: number, rows: number): void { this.terminal?.resize(cols, rows); }
  snapshot(): string { return stripVTControlCharacters(this.output.replaceAll('\x1b[1E', '\n')); }
  close(): void {
    this.dataListener?.dispose();
    this.dataListener = undefined;
    if (this.terminal) {
      this.terminal.kill();
      this.terminal = undefined;
    }
  }

  async waitFor(expected: string | RegExp, timeout = 10_000, after = 0): Promise<void> {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const output = this.snapshot().slice(after);
      if (typeof expected === 'string' ? output.includes(expected) : expected.test(output)) return;
      await new Promise<void>(resolve => setTimeout(resolve, 30));
    }
    throw new Error(`Terminal did not display ${String(expected)}:\n${this.snapshot()}`);
  }
}
