import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { atomicWriteJson, withFileLock } from '../../utils/atomicFile.js';
import { isRecord } from './record.js';
import { parseSessionTransfer, parseTransferReceipt, transferMessageContent, type SessionTransfer, type TransferReceipt } from './session-transfer.js';

/** Import once into the CLI's durable session format; no imported prompt is executed. */
export async function importTransferSession(snapshot: SessionTransfer, receipt: TransferReceipt, workspace: string, directory: string): Promise<string> {
  const value = parseSessionTransfer(snapshot), transfer = parseTransferReceipt(receipt);
  const root = path.resolve(workspace);
  if (!(await fs.stat(root)).isDirectory()) { throw new Error('Choose an existing workspace directory.'); }
  await fs.mkdir(directory, { recursive: true });
  const id = `web-${transfer.id}`, destination = path.join(directory, id);
  const lock = path.join(directory, 'index.json.lock');
  return withFileLock(lock, async () => {
    let temporary: string | undefined;
    try {
      let existing: unknown;
      try { existing = JSON.parse(await fs.readFile(path.join(destination, 'metadata.json'), 'utf8')); }
      catch (error) { if (!isRecord(error) || error.code !== 'ENOENT') { throw error; } }
      if (existing !== undefined && (!isRecord(existing) || !isRecord(existing.importedFrom) || existing.importedFrom.originalId !== transfer.id ||
          existing.importedFrom.accountId !== transfer.accountId || existing.projectPath !== root)) {
        throw new Error('This transfer was already imported into another workspace.');
      }
      let index: unknown;
      try { index = JSON.parse(await fs.readFile(path.join(directory, 'index.json'), 'utf8')); }
      catch (error) { if (!isRecord(error) || error.code !== 'ENOENT') { throw error; } index = { sessions: [], byProject: {} }; }
      if (!isRecord(index) || !Array.isArray(index.sessions) || !isRecord(index.byProject)) { throw new Error('The local session index is unavailable.'); }
      if (existing === undefined) {
        temporary = await fs.mkdtemp(path.join(directory, `${id}.import-`));
        const metadata = { sessionId: id, projectPath: root, projectName: path.basename(root), model: value.model,
          createdAt: value.createdAt, lastActiveAt: new Date().toISOString(), messageCount: value.messages.length, status: 'completed', summary: value.title,
          client: 'web', importedFrom: { source: 'Autohand Code Web', originalId: transfer.id, accountId: transfer.accountId, importedAt: new Date().toISOString() } };
        await fs.writeFile(path.join(temporary, 'metadata.json'), JSON.stringify(metadata, null, 2), { mode: 0o600 });
        await fs.writeFile(path.join(temporary, 'conversation.jsonl'), value.messages.map(message => JSON.stringify({ role: message.role, content: transferMessageContent(message),
          ...(message.images?.length ? { attachmentNames: message.images.map(image => image.name) } : {}), timestamp: message.createdAt })).join('\n') + '\n', { mode: 0o600 });
        await fs.rename(temporary, destination); temporary = undefined;
      }
      // Recover an interrupted index update without rewriting an already resumed conversation.
      if (!index.sessions.some((entry: unknown) => isRecord(entry) && entry.id === id)) {
        index.sessions.push({ id, projectPath: root, createdAt: value.createdAt, summary: value.title, importedFrom: { source: 'Autohand Code Web', originalId: transfer.id } });
      }
      const project: unknown = index.byProject[root];
      if (project !== undefined && (!Array.isArray(project) || project.some((entry: unknown) => typeof entry !== 'string'))) { throw new Error('The local project session index is unavailable.'); }
      index.byProject[root] = [...new Set([...(Array.isArray(project) ? project as string[] : []), id])];
      await atomicWriteJson(path.join(directory, 'index.json'), index);
      return id;
    } finally {
      if (temporary) { await fs.rm(temporary, { recursive: true, force: true }); }
    }
  }, { waitTimeoutMs: 10_000, retryDelayMs: 25 });
}
