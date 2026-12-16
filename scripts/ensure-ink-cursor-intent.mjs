import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const marker = '// Autohand: retain cursor intent until useCursor updates it or unmounts.';
const transientCursor = 'cursorDirty ? cursorPosition : undefined';
const count = (text, fragment) => text.split(fragment).length - 1;

// Replace a file's contents through a fresh inode so Bun's shared
// package-cache hardlinks remain untouched.
async function replaceFile(target, contents) {
  const temporaryFile = `${target}.${randomUUID()}.tmp`;
  try {
    const { mode } = await stat(target);
    await writeFile(temporaryFile, contents, { flag: 'wx', mode: mode & 0o777 });
    await rename(temporaryFile, target);
  } finally {
    await rm(temporaryFile, { force: true });
  }
}

// Ink 7.1.1 clears the screen and scrollback, then rewrites every line, on
// each React commit while the frame is taller than the viewport, even when
// nothing changed. Skip that path when neither the frame, the static output
// nor the cursor moved. Falling through to the throttled log instead would
// hide the caret: log-update's first render() hides it and, with nothing to
// draw, never shows it again.
const overflowMarker = '// Autohand: repaint an overflowing frame only when it or the cursor moved.';
const overflowBranch = '        if (shouldClearTerminal) {\n';
const guardedOverflowBranch = `        ${overflowMarker}\n        if (shouldClearTerminal && !hasStaticOutput && !this.log.willRender(outputToRender)) {\n            return;\n        }\n${overflowBranch}`;

// Ink's resize listener runs before React's viewport subscription. Painting
// immediately therefore serializes the previous viewport, and its separate
// log clear can be published before the throttled replacement frame arrives.
const resizeMarker = '// Autohand: wait for React viewport commits before painting a resize.';
const resizeBranch = `    resized = () => {
        const currentWidth = getWindowSize(this.options.stdout).columns;
        if (currentWidth < this.lastTerminalWidth) {
            // We clear the screen when decreasing terminal width to prevent duplicate overlapping re-renders.
            this.log.clear();
            this.lastOutput = '';
            this.lastOutputToRender = '';
        }
        this.calculateLayout();
        dom.emitLayoutListeners(this.rootNode);
        this.onRender();
        this.lastTerminalWidth = currentWidth;
    };
`;
const deferredResizeBranch = `    ${resizeMarker}
    pendingResize;
    resized = () => {
        if (this.isUnmounted || this.isUnmounting || this.isSuspended) {
            return;
        }
        this.throttledLog.cancel?.();
        this.throttledOnRender?.cancel();
        if (this.pendingResize !== undefined) {
            return;
        }
        this.pendingResize = setImmediate(() => {
            this.pendingResize = undefined;
            if (this.isUnmounted || this.isUnmounting || this.isSuspended) {
                return;
            }
            const currentWidth = getWindowSize(this.options.stdout).columns;
            const sync = this.shouldSync();
            if (sync) {
                this.options.stdout.write(bsu);
            }
            try {
                if (currentWidth < this.lastTerminalWidth) {
                    this.log.clear();
                    this.lastOutput = '';
                    this.lastOutputToRender = '';
                }
                this.calculateLayout();
                dom.emitLayoutListeners(this.rootNode);
                this.onRender();
                settleThrottle(this.throttledLog, true);
                this.lastTerminalWidth = currentWidth;
            }
            finally {
                if (sync) {
                    this.options.stdout.write(esu);
                }
            }
        });
    };
`;
const renderBranch = `    onRender = () => {
        this.hasPendingThrottledRender = false;
        if (this.isUnmounted) {
            return;
        }
`;
const suspendedRenderBranch = `        if (this.isSuspended) {
            if (this.nextRenderCommit) {
                this.nextRenderCommit.resolve();
                this.nextRenderCommit = undefined;
            }
            return;
        }
`;
const deferredSuspendedRenderBranch = `${suspendedRenderBranch}        if (this.pendingResize !== undefined) {
            return;
        }
`;
const unmountBranch = `        this.isUnmounting = true;
`;
const deferredUnmountBranch = `${unmountBranch}        if (this.pendingResize !== undefined) {
            clearImmediate(this.pendingResize);
            this.pendingResize = undefined;
        }
`;
const suspendMarker = '// Autohand: release a pending resize before handing off the terminal.';
const suspendBranch = `        this.isSuspended = true;
`;
const deferredSuspendBranch = `${suspendBranch}        ${suspendMarker}
        if (this.pendingResize !== undefined) {
            clearImmediate(this.pendingResize);
            this.pendingResize = undefined;
        }
`;

function resolveInkRoot(packageRoot) {
  const require = createRequire(
    packageRoot ? join(packageRoot, 'package.json') : import.meta.url,
  );
  return dirname(dirname(require.resolve('ink')));
}

function repairRendererSource(rendererSource) {
  let repairedRenderer = rendererSource;
  if (rendererSource.includes(overflowMarker)) {
    if (count(rendererSource, guardedOverflowBranch) !== 1 || count(rendererSource, overflowBranch) !== 1) {
      throw new Error('Ink overflow repair found an incomplete patch. Reinstall Ink 7.1.1.');
    }
  } else {
    if (count(rendererSource, overflowBranch) !== 1
      || !rendererSource.includes("const hasStaticOutput = staticOutput !== '';")) {
      throw new Error('Ink overflow repair found an unexpected renderer. Revalidate the patch before installing.');
    }
    repairedRenderer = repairedRenderer.replace(overflowBranch, guardedOverflowBranch);
  }

  if (repairedRenderer.includes(resizeMarker)) {
    if (count(repairedRenderer, deferredResizeBranch) !== 1
      || count(repairedRenderer, renderBranch) !== 1
      || count(repairedRenderer, deferredSuspendedRenderBranch) !== 1
      || count(repairedRenderer, deferredUnmountBranch) !== 1
      || count(repairedRenderer, deferredSuspendBranch) !== 1) {
      throw new Error('Ink resize repair found an incomplete patch. Reinstall Ink 7.1.1.');
    }
  } else {
    if (count(repairedRenderer, resizeBranch) !== 1
      || count(repairedRenderer, renderBranch) !== 1
      || count(repairedRenderer, suspendedRenderBranch) !== 1
      || count(repairedRenderer, unmountBranch) !== 1
      || count(repairedRenderer, suspendBranch) !== 1) {
      throw new Error('Ink resize repair found an unexpected renderer. Revalidate the patch before installing.');
    }
    repairedRenderer = repairedRenderer.replace(resizeBranch, deferredResizeBranch)
      .replace(suspendedRenderBranch, deferredSuspendedRenderBranch)
      .replace(unmountBranch, deferredUnmountBranch)
      .replace(suspendBranch, deferredSuspendBranch);
  }

  return repairedRenderer;
}

function repairLogUpdateSource(source) {
  if (source.startsWith(marker)) {
    if (source.includes(transientCursor)
      || count(source, 'const getActiveCursor = () => (cursorPosition);') !== 2
      || count(source, 'const activeCursor = cursorPosition;') !== 2) {
      throw new Error('Ink cursor repair found an incomplete patch. Reinstall Ink 7.1.1.');
    }
    return source;
  }

  if (count(source, transientCursor) !== 4
    || count(source, `const getActiveCursor = () => (${transientCursor});`) !== 2
    || count(source, `const activeCursor = ${transientCursor};`) !== 2) {
    throw new Error('Ink cursor repair found an unexpected renderer. Revalidate the patch before installing.');
  }

  return `${marker}\n${source.replaceAll(transientCursor, 'cursorPosition').replaceAll(
    '// Only use cursor if setCursorPosition was called since last render.\n        // This ensures stale positions don\'t persist after component unmount.',
    '// useCursor explicitly clears its position on disable and unmount.',
  )}`;
}

export async function ensureInkCursorIntent(options = {}) {
  const inkRoot = options.inkRoot ?? resolveInkRoot(options.packageRoot);
  const { version } = JSON.parse(await readFile(join(inkRoot, 'package.json'), 'utf8'));
  if (version !== '7.1.1') {
    throw new Error(`Ink cursor repair requires 7.1.1; found ${version}. Revalidate the repair before changing Ink.`);
  }

  const file = join(inkRoot, 'build', 'log-update.js');
  const rendererFile = join(inkRoot, 'build', 'ink.js');
  const [source, rendererSource] = await Promise.all([
    readFile(file, 'utf8'),
    readFile(rendererFile, 'utf8'),
  ]);

  const repairedRenderer = repairRendererSource(rendererSource);
  const repairedLogUpdate = repairLogUpdateSource(source);

  const writes = [];
  const patchedFiles = [];
  if (repairedRenderer !== rendererSource) {
    patchedFiles.push(rendererFile);
    writes.push(replaceFile(rendererFile, repairedRenderer));
  }
  if (repairedLogUpdate !== source) {
    patchedFiles.push(file);
    writes.push(replaceFile(file, repairedLogUpdate));
  }
  if (writes.length > 0) {
    await Promise.all(writes);
  }

  return {
    status: patchedFiles.length > 0 ? 'patched' : 'unchanged',
    patchedFiles,
  };
}

function isMainModule() {
  const entry = process.argv[1];
  if (!entry) return false;
  const candidates = [resolve(entry)];
  try {
    candidates.push(realpathSync(entry));
  } catch {
    // Ignore if entry cannot be realpath-resolved.
  }
  return candidates.some((candidate) => import.meta.url === pathToFileURL(candidate).href);
}

if (isMainModule()) {
  await ensureInkCursorIntent();
}
