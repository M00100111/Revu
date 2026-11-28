import { spawn } from 'node:child_process';
import { lstat, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { GitCommandRecord, GitCommandSource, GitRepositoryConfig } from '../shared/gitPage';
import { concealGitCredentials, formatGitCommand, gitConfigCommands } from '../shared/gitPage';
import { git, GitExitError } from './git';
import { GitCommandHistory } from './gitCommandHistory';

// Do not treat a permission error, a bare repository, or broken metadata as an empty folder.
export async function gitWorktree(folder: string): Promise<string | null> {
  try {
    const root = await git(folder, ['rev-parse', '--show-toplevel'], [0], { LC_ALL: 'C' });
    return realpath(root.toString('utf8').replace(/\r?\n$/, ''));
  } catch (error) {
    if (!(error instanceof GitExitError) || error.code !== 128 ||
        !/^fatal: not a git repository \(or any (?:of the parent directories|parent up to mount point)/i.test(error.stderr)) throw error;
    for (let current = folder; ; current = dirname(current)) {
      try { await lstat(join(current, '.git')); }
      catch (statError) {
        if ((statError as NodeJS.ErrnoException).code !== 'ENOENT') throw statError;
        if (current === dirname(current)) break;
        continue;
      }
      throw new Error('The existing .git metadata could not be opened.');
    }
    return null;
  }
}

function requireSuccess(record: GitCommandRecord) {
  if (record.status !== 'Succeeded') throw new Error(record.output.trim() || 'Git command failed.');
}

export class GitPageService {
  readonly commands: GitCommandHistory;
  private fetches = new Map<string, { manual: boolean; record?: GitCommandRecord; result: Promise<GitCommandRecord> }>();
  private changes = new Map<string, Promise<unknown>>();

  constructor(historyFile: string, notify: (record: GitCommandRecord) => void = () => {}) {
    this.commands = new GitCommandHistory(historyFile, notify);
  }

  private async serialize<T>(key: string, change: () => Promise<T>) {
    const result = (this.changes.get(key) ?? Promise.resolve()).catch(() => {}).then(change);
    this.changes.set(key, result);
    try { return await result; }
    finally { if (this.changes.get(key) === result) this.changes.delete(key); }
  }

  async repository(folder: string) {
    const root = await gitWorktree(folder);
    if (!root) throw new Error('This project does not belong to a Git working tree.');
    return root;
  }

  async initialize(folder: string) {
    return this.serialize('initialize', async () => {
      const existing = await gitWorktree(folder);
      if (existing) return existing;
      const record = await this.run(folder, ['init', '.'], 'manual');
      requireSuccess(record);
      return this.repository(folder);
    });
  }

  async config(root: string): Promise<GitRepositoryConfig> {
    async function readValue(key: string, local: boolean) {
      const result = await git(root, ['config', ...(local ? ['--local'] : []), '-z', '--get-all', key], [0, 1]);
      const values = result.toString('utf8').split('\0').slice(0, -1);
      return (local ? values.at(-1) : values[0]) ?? '';
    }
    const [userName, email, names] = await Promise.all([
      readValue('user.name', true), readValue('user.email', true), git(root, ['remote']),
    ]);
    const remotes = await Promise.all(names.toString('utf8').split(/\r?\n/).filter(Boolean).map(async name => ({
      name, url: await readValue('remote.' + name + '.url', false),
    })));
    return { userName, email, remotes };
  }

  async saveConfig(root: string, original: GitRepositoryConfig, edited: GitRepositoryConfig) {
    return this.serialize(root, async () => {
      const commands = gitConfigCommands(original, edited, await this.config(root));
      for (const args of commands) {
        if (args[0] === 'remote' && args[1] === 'add')
          await git(root, ['check-ref-format', 'refs/remotes/' + args[3] + '/test']);
      }
      for (const args of commands) requireSuccess(await this.run(root, args, 'manual'));
      return this.config(root);
    });
  }

  async fetch(root: string, source: GitCommandSource) {
    if (source !== 'manual' && source !== 'auto') throw new Error('Invalid Fetch source.');
    const current = this.fetches.get(root);
    if (current) {
      if (source === 'manual') {
        current.manual = true;
        if (current.record) this.commands.manual(current.record);
      }
      return current.result;
    }
    const task = {
      manual: source === 'manual', record: undefined as GitCommandRecord | undefined,
      result: this.run(root, ['fetch', '--all'], source, record => {
        task.record = record;
        if (task.manual) this.commands.manual(record);
      }),
    };
    this.fetches.set(root, task);
    try { return await task.result; }
    finally { this.fetches.delete(root); }
  }

  private async run(root: string, args: string[], source: GitCommandSource, started?: (record: GitCommandRecord) => void) {
    const record = await this.commands.start(root, formatGitCommand(args), source);
    started?.(record);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let output = '';
    const publish = () => {
      record.output = concealGitCredentials(output);
      this.commands.publish(record);
      timer = undefined;
    };
    try {
      await this.commands.checkpoint();
      const exitCode = await new Promise<number | null>((resolve, reject) => {
        const child = spawn('git', args, {
          cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        });
        for (const stream of [child.stdout, child.stderr]) {
          stream.setEncoding('utf8');
          stream.on('data', (chunk: string) => {
            output += chunk;
            timer ??= setTimeout(publish, 40);
          });
        }
        child.once('error', reject);
        child.once('close', resolve);
      });
      record.status = exitCode === 0 ? 'Succeeded' : 'Failed';
      if (exitCode !== 0 && !output.trim()) output = 'Git exited with code ' + exitCode + '.';
    } catch (error) {
      record.status = 'Failed';
      output += (output ? '\n' : '') + (error instanceof Error ? error.message : String(error));
    }
    clearTimeout(timer);
    record.finishedAt = Date.now();
    publish();
    await this.commands.checkpoint();
    return record;
  }
}
