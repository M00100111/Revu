import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { GitCommandRecord, GitCommandSource } from '../shared/gitPage';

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
      for (const record of [...history.records, history.lastManual]) {
        if (record?.status === 'Running') {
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
      if (history.records.length > limit) {
        history.records.length = limit;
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

  async start(root: string, command: string, source: GitCommandSource) {
    await this.ready();
    const history = this.repository(root);
    const record: GitCommandRecord = {
      id: randomUUID(), root, command, source, status: 'Running',
      startedAt: Date.now(), finishedAt: null, output: '',
    };
    history.records.unshift(record);
    history.records.splice(this.limit);
    if (source === 'manual') history.lastManual = record;
    this.notify(record);
    return record;
  }

  manual(record: GitCommandRecord) {
    if (record.source === 'auto') {
      record.source = 'manual';
      this.repository(record.root).lastManual = record;
      this.notify(record);
    }
  }

  publish(record: GitCommandRecord) {
    this.notify(record);
  }

  checkpoint() { return this.persist(); }
}
