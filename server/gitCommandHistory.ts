import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { limitGitCommandHistory } from '../shared/gitCommandHistory';
import { concealGitCredentials, type GitCommandRecord, type GitCommandSource, type GitExecutionTracking } from '../shared/gitPage';

interface RepositoryHistory {
  records: GitCommandRecord[];
  lastManual: GitCommandRecord | null;
}

export class GitCommandHistory {
  private repositories = new Map<string, RepositoryHistory>();
  private loading?: Promise<void>;
  private writing = Promise.resolve();
  private limit = 200;

  constructor(private file: string, private notify: (record: GitCommandRecord) => void) {}

  private ready() {
    this.loading ??= this.load().catch(error => {
      this.loading = undefined;
      throw error;
    });
    return this.loading;
  }

  private async load() {
    let stored: [string, RepositoryHistory][];
    try { stored = JSON.parse(await readFile(this.file, 'utf8')); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    for (const [root, history] of stored) {
      // Older histories could evict the latest manual command but kept a separate copy.
      if (history.lastManual && !history.records.some(record => record.id === history.lastManual?.id)) {
        history.records.push(history.lastManual);
        history.records.sort((a, b) => b.startedAt - a.startedAt);
      }
      history.lastManual = history.records.find(record => record.source === 'manual') ?? null;
      for (const record of history.records) {
        if (record.status === 'Running') {
          record.status = 'Failed';
          record.output += '\nRevu closed before the command result was recorded.';
          const interrupted = record.steps?.find(step => step.status === 'Running');
          if (interrupted) {
            interrupted.status = 'Failed';
            interrupted.output += '\nRevu closed before the command result was recorded.';
          }
        }
      }
      this.repositories.set(root, history);
    }
  }

  private repository(root: string) {
    let history = this.repositories.get(root);
    if (!history) {
      history = { records: [], lastManual: null };
      this.repositories.set(root, history);
    }
    return history;
  }

  private persist() {
    const write = this.writing.then(async () => {
      await mkdir(dirname(this.file), { recursive: true });
      const temp = this.file + '.' + process.pid + '.tmp';
      await writeFile(temp, JSON.stringify([...this.repositories]), { encoding: 'utf8', mode: 0o600 });
      await rename(temp, this.file);
    });
    this.writing = write.catch(() => {});
    return write;
  }

  async setLimit(limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Enter a positive history limit.');
    await this.ready();
    this.limit = limit;
    let changed = false;
    for (const history of this.repositories.values()) {
      const retained = limitGitCommandHistory(history.records, limit);
      if (history.records.length !== retained.length) {
        history.records = retained;
        changed = true;
      }
    }
    if (changed) await this.persist();
  }

  async list(root: string) {
    await this.ready();
    return this.repository(root).records.map(record => ({ ...record }));
  }

  async latestManual(root: string) {
    await this.ready();
    return this.repository(root).lastManual;
  }

  private add(record: GitCommandRecord) {
    const history = this.repository(record.root);
    history.records = limitGitCommandHistory([record, ...history.records], this.limit);
    if (record.source === 'manual') history.lastManual = record;
    this.notify(record);
    return record;
  }

  async start(root: string, command: string, source: GitCommandSource, execution?: GitExecutionTracking) {
    await this.ready();
    return this.add({id: randomUUID(), root, command, source, status: 'Running',
      startedAt: Date.now(), finishedAt: null, output: '', ...execution});
  }

  async rejected(root: string, command: string, output: string, execution?: GitExecutionTracking) {
    await this.ready();
    const now = Date.now();
    const record = this.add({id: randomUUID(), root, command: concealGitCredentials(command), source: 'manual', status: 'Failed',
      startedAt: now, finishedAt: now, output: concealGitCredentials(output), ...execution});
    await this.persist();
    return record;
  }

  manual(record: GitCommandRecord) {
    if (record.source === 'auto') {
      record.source = 'manual';
      const history = this.repository(record.root);
      if (!history.records.includes(record)) {
        history.records.unshift(record);
        history.records.sort((a, b) => b.startedAt - a.startedAt);
      }
      history.records = limitGitCommandHistory(history.records, this.limit);
      history.lastManual = history.records.find(item => item.source === 'manual') ?? null;
      this.notify(record);
    }
  }

  publish(record: GitCommandRecord) {
    this.notify(record);
  }

  checkpoint() { return this.persist(); }
}
