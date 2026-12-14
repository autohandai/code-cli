/** @license Apache-2.0 */
import { randomInt } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import type { ChatImagePreview } from '../session/chatLog.js';
import { readImageHeader } from '../utils/imageHeader.js';

const MAX_BYTES = 16 * 1024 * 1024;
const MAX_PREVIEWS = 12;
const MAX_ROWS = 14;
const MAX_COLUMNS = 48;
const CELL = '\u{10eeee}';
// First 14 row numbers from the kitty graphics protocol's rowcolumn-diacritics table.
const ROW_MARKS = '\u0305\u030d\u030e\u0310\u0312\u033d\u033e\u033f\u0346\u034a\u034b\u034c\u0350\u0351';
const esc = '\x1b';
type Mode = 'kitty' | 'cells';
export function terminalPreviewMode(out = process.stdout, env = process.env): Mode | undefined {
  if (!out.isTTY || env.TERM === 'dumb' || env.NO_COLOR !== undefined) return undefined;
  if (!env.TMUX && !env.STY && (env.TERM === 'xterm-kitty' || env.TERM === 'xterm-ghostty'
    || env.TERM_PROGRAM === 'ghostty' || env.KITTY_WINDOW_ID)) return 'kitty';
  return 'cells';
}

export async function readWorkspaceImage(root: string, destination: string): Promise<Buffer | undefined> {
  if (/^[/\\]{2}/.test(destination) || (/^[a-z][\w+.-]*:/i.test(destination) && !destination.startsWith('file:') && !path.isAbsolute(destination))) return;
  const file = destination.startsWith('file:') ? fileURLToPath(destination) : decodeURIComponent(destination);
  const requested = path.resolve(root, file);
  const inside = (parent: string, child: string) => {
    const relative = path.relative(parent, child);
    return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
  };
  if (!inside(root, requested)) return;
  const base = await realpath(root);
  const resolved = await realpath(requested);
  if (!inside(base, resolved)) return;
  const handle = await open(resolved, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.size < 1 || opened.size > MAX_BYTES) return;
    const checked = await realpath(requested);
    if (checked !== resolved) return;
    const current = await stat(checked);
    if (opened.ino !== current.ino || opened.dev !== current.dev) return;
    const data = Buffer.alloc(opened.size);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
      if (!bytesRead) return;
      offset += bytesRead;
    }
    return data;
  } finally { await handle.close(); }
}

async function pixels(input: Buffer, maxSide: number, signal: AbortSignal) {
  const header = readImageHeader(input);
  if (!header || header.width * header.height > 16_000_000) return;
  if (header.mimeType === 'image/gif') {
    const { default: sharp } = await import('sharp');
    signal.throwIfAborted();
    const { data, info } = await sharp(input, { limitInputPixels: 16_000_000 }).resize(maxSide, maxSide, { fit: 'inside', withoutEnlargement: true }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height };
  }
  const { resizeImagePixels } = await import('../utils/wasmImageCodec.js');
  return resizeImagePixels(input, maxSide, signal);
}

function graphics(command: string, payload = ''): string {
  return esc + '_G' + command + (payload ? ';' + payload : '') + esc + '\\';
}

async function prepare(input: Buffer, mode: Mode, availableColumns: number, signal: AbortSignal, id: number) {
  if (!input.length || input.length > MAX_BYTES) return;
  const img = await pixels(input, mode === 'kitty' ? 640 : MAX_COLUMNS, signal);
  signal.throwIfAborted();
  if (!img) return;
  const scale = Math.min(Math.max(1, availableColumns) / img.width, MAX_COLUMNS / img.width, 2 * MAX_ROWS / img.height, mode === 'kitty' ? 1 / 8 : 1);
  const cols = Math.max(1, Math.round(img.width * scale));
  const rows = Math.max(1, Math.round(img.height * scale / 2));
  const lines: string[] = [];
  if (mode === 'kitty') {
    const color = [id >>> 16, (id >>> 8) & 255, id & 255].join(';');
    for (let y = 0; y < rows; y++) lines.push(esc + '[38;2;' + color + 'm' + CELL + ROW_MARKS[y] + CELL.repeat(cols - 1) + esc + '[39m');
    const data = deflateSync(img.data).toString('base64');
    let upload = '';
    for (let i = 0; i < data.length; i += 4096) {
      const first = i === 0 ? `a=T,f=32,o=z,s=${img.width},v=${img.height},i=${id},U=1,c=${cols},r=${rows},` : '';
      upload += graphics(first + 'q=2,m=' + Number(i + 4096 < data.length), data.slice(i, i + 4096));
    }
    return { lines, upload };
  }
  const { data, width, height } = img;
  function colorAt(x: number, y: number, background: boolean): string {
    const i = 4 * (Math.floor(y * height / (2 * rows)) * width + Math.floor(x * width / cols));
    const alpha = data[i + 3]! / 255;
    if (!alpha) return '';
    return (background ? '48' : '38') + ';2;' + [0, 1, 2].map(c => Math.round(data[i + c]! * alpha)).join(';');
  }
  for (let y = 0; y < rows; y++) {
    let line = '';
    for (let x = 0; x < cols; x++) {
      const top = colorAt(x, 2 * y, false);
      const bottom = colorAt(x, 2 * y + 1, true);
      if (top) line += esc + '[' + top + ';' + (bottom || '49') + 'm▀';
      else if (bottom) line += esc + '[49;' + bottom.replace(/^48/, '38') + 'm▄';
      else line += esc + '[0m ';
    }
    lines.push(line + esc + '[0m');
  }
  return { lines, upload: '' };
}

/** The transcript retains only thumbnails. Decode one at a time, and release terminal-owned images on eviction. */
export class TerminalImageGallery {
  private queue: Promise<void> = Promise.resolve();
  private pending = 0;
  private nextId = randomInt(1, 0x1000000);
  private controller = new AbortController();
  private entries: { id: number; native: boolean }[] = [];

  show(load: () => Buffer | undefined | Promise<Buffer | undefined>, publish: (preview: ChatImagePreview, evicted?: number) => void): void {
    const mode = terminalPreviewMode();
    if (!mode || this.pending >= 6) return;
    const { signal } = this.controller;
    this.pending++;
    this.queue = this.queue.then(async () => {
      signal.throwIfAborted();
      const input = await load();
      signal.throwIfAborted();
      if (!input) return;
      const id = this.nextId;
      this.nextId = id % 0xffffff + 1;
      const preview = await prepare(input, mode, (process.stdout.columns || 80) - 6, signal, id);
      signal.throwIfAborted();
      if (!preview) return;
      if (preview.upload) process.stdout.write(preview.upload);
      this.entries.push({ id, native: !!preview.upload });
      const oldest = this.entries.length > MAX_PREVIEWS ? this.entries.shift() : undefined;
      if (oldest?.native) process.stdout.write(graphics('a=d,d=I,q=2,i=' + oldest.id));
      publish({ id, lines: preview.lines }, oldest?.id);
    }).catch(() => { /* The attachment label or Markdown link remains usable. */ })
      .finally(() => { if (signal === this.controller.signal) this.pending--; });
  }

  clear(): void {
    this.controller.abort();
    this.controller = new AbortController();
    this.queue = Promise.resolve();
    this.pending = 0;
    for (const entry of this.entries) if (entry.native) process.stdout.write(graphics('a=d,d=I,q=2,i=' + entry.id));
    this.entries = [];
  }
}
