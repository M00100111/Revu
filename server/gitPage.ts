import { spawn } from 'node:child_process';
import { lstat, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { GitCommandRecord, GitCommandSource, GitExecutionTracking, GitRepositoryConfig } from '../shared/gitPage';
import { concealGitCredentials, formatGitCommand, gitConfigCommands } from '../shared/gitPage';
import { git, GitExitError } from './git';
import { GitCommandHistory } from './gitCommandHistory';
import { chunkCommand, statusCommands, type GitStatusAction } from '../shared/gitStatus';
import { checkConflictResolution, currentHead, ignoreFile, repositoryStatus } from './gitStatus';
import { applyStashAction } from './gitStash';
import { runGitIntegration } from './gitIntegration';
import { runGitCommitAction } from './gitCommitActions';
import { commitActionCommand, type GitCommitAction } from '../shared/gitCommitActions';
import type { GitStashAction } from '../shared/gitStash';
import { integrationCommand, type GitIntegrationAction, type GitIntegrationResult } from '../shared/gitIntegration';
import { applyBranchAction } from './gitBranches';
import { pushBranches } from './gitPush';
import type { GitBranchAction } from '../shared/gitBranches';
import { pushArguments, type GitPushRequest } from '../shared/gitPush';
import type { GitWorktreeAction } from '../shared/gitWorktrees';
import { applyWorktreeAction, previewPrune, repositoryWorktrees, worktreeCommonDir } from './gitWorktrees';
import type { GitWorktreeCreateRequest } from '../shared/gitWorktreeCreate';
import { prepareWorktreeCreate } from './gitWorktreeCreate';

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

interface FetchTask {
  manual: boolean;
  executionIds: Set<string>;
  record?: GitCommandRecord;
  result: Promise<GitCommandRecord>;
}

interface CommandOptions {
  execution?: GitExecutionTracking;
  started?: (record: GitCommandRecord) => void;
  showSteps?: boolean;
  cwd?: string;
}

export class GitPageService {
  readonly commands: GitCommandHistory;
  private fetches = new Map<string, FetchTask>();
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

  private attachManualFetch(task: FetchTask) {
    const record = task.record;
    if (!record || !task.manual) return;
    const [first, ...joined] = task.executionIds;
    const changed = first !== record.executionId || joined.length !== (record.joinedExecutionIds?.length ?? 0);
    if (first) record.executionId = first;
    if (joined.length) record.joinedExecutionIds = joined;
    if (record.source === 'auto') this.commands.manual(record);
    else if (changed) this.commands.publish(record);
  }

  async fetch(root: string, source: GitCommandSource, executionId?: string) {
    if (source !== 'manual' && source !== 'auto') throw new Error('Invalid Fetch source.');
    const current = this.fetches.get(root);
    if (current) {
      if (source === 'manual') {
        current.manual = true;
        if (executionId) current.executionIds.add(executionId);
        this.attachManualFetch(current);
        // A caller can join after the last command event while its disk write is pending.
        if (current.record?.finishedAt != null) await this.commands.checkpoint();
      }
      return current.result;
    }
    const task: FetchTask = {
      manual: source === 'manual',
      executionIds: new Set(executionId ? [executionId] : []),
      result: this.run(root, ['fetch', '--all'], source, {
        execution: executionId ? {executionId} : undefined,
        started: record => {
          task.record = record;
          this.attachManualFetch(task);
        },
      }),
    };
    this.fetches.set(root, task);
    try { return await task.result; }
    finally { this.fetches.delete(root); }
  }

  async branchAction(root: string, action: GitBranchAction) {
    return this.serialize(root, () => applyBranchAction(root, action,
      async args => requireSuccess(await this.run(root, args, 'manual'))));
  }

  worktrees(root: string) {
    return repositoryWorktrees(root);
  }

  private worktreeRunner(root: string) {
    return async (cwd: string, args: string[]) => {
      const result = await this.runCommands(root, [args], 'manual', {cwd});
      requireSuccess(result);
      return result.output;
    };
  }

  previewWorktreePrune(root: string, historyRoot = root) {
    return previewPrune(root, this.worktreeRunner(historyRoot));
  }

  private async serializeWorktree<T>(root: string, mutate: () => Promise<T>) {
    const common = await worktreeCommonDir(root);
    const key = 'worktree:' + (process.platform === 'win32' ? common.toLowerCase() : common);
    return this.serialize(key, mutate);
  }

  async validateWorktreeCreate(root: string, request: GitWorktreeCreateRequest) {
    try { await prepareWorktreeCreate(root, request); return null; }
    catch (error) { return error instanceof Error ? error.message : String(error); }
  }

  createWorktree(root: string, request: GitWorktreeCreateRequest) {
    return this.serializeWorktree(root, async () => {
      const {args, path} = await prepareWorktreeCreate(root, request);
      requireSuccess(await this.run(root, args, 'manual'));
      return path;
    });
  }

  worktreeAction(root: string, action: GitWorktreeAction, beforeRun?: () => Promise<void>, historyRoot = root) {
    return this.serializeWorktree(root, () => applyWorktreeAction(root, action, this.worktreeRunner(historyRoot), beforeRun));
  }

  async pushBranches(root: string, rows: GitPushRequest[], executionId?: string) {
    return this.serialize(root, () => pushBranches(root, rows, async (args, source, local) => {
      const execution = executionId && local ? {executionId, executionItem: local} : undefined;
      requireSuccess(await this.run(root, args, source, {execution}));
    }, async (row, error) => {
      const command = row.force && !row.expectedSha ? 'Push ' + row.local : formatGitCommand(pushArguments(row));
      const execution = executionId ? {executionId, executionItem: row.local} : undefined;
      await this.commands.rejected(root, command, 'Push did not start. ' + error, execution);
    }));
  }

  async statusAction(root: string, action: GitStatusAction) {
    return this.serialize(root, async () => {
      const status = await repositoryStatus(root);
      if (action.type === 'resolve') {
        if (!status.conflicts.includes(action.path)) throw new Error('The file is no longer in conflict. Refresh Status.');
        await checkConflictResolution(root,action.path);
      }
      if (action.type === 'stageAll') {
        for (const path of status.conflicts) await checkConflictResolution(root,path);
      }
      if ('file' in action) {
        const rows = action.type === 'unstage' ? status.staged : status.working;
        const file = rows.find(row => row.path === action.file.path);
        if (!file || file.kind !== action.file.kind || file.untracked !== action.file.untracked)
          throw new Error('The file status changed. Review the updated list and retry.');
        if (action.type === 'ignore') {
          if (!file.untracked) throw new Error('Only untracked files can be ignored.');
          await ignoreFile(root, file.path);
          return {head: status.head};
        }
        if (action.type === 'discard' && file.untracked) throw new Error('Only tracked changes can be discarded.');
      }
      if (action.type === 'clear') {
        if ([action.staged, action.unstaged, action.untracked].some(value => typeof value !== 'boolean'))
          throw new Error('Invalid Clear options.');
        if (action.staged && !status.head) throw new Error('Requires an initial commit.');
        if (action.staged && !action.unstaged) throw new Error('Clearing staged changes also clears unstaged changes.');
      }
      if (action.type === 'commit') {
        if (typeof action.message !== 'string' || !action.message.trim() || action.message.includes('\0'))
          throw new Error('Enter a commit message.');
        if (!status.staged.length) throw new Error('No staged changes to commit.');
        if (status.conflicts.length || status.operationInProgress) throw new Error('Finish the current Git operation before creating a commit.');
      }
      const commands = statusCommands(action, status);
      if (!commands.length) throw new Error('No changes selected.');
      requireSuccess(await this.runCommands(root, commands, 'manual', {showSteps: action.type === 'clear'}));
      return {head: await currentHead(root)};
    });
  }

  async integration(root:string,action:GitIntegrationAction,executionId?:string) {
    return this.runIntegrationAction(root, executionId, () => integrationCommand(action), run => runGitIntegration(root, action, run));
  }

  async commitAction(root: string, action: GitCommitAction, executionId?: string) {
    return this.runIntegrationAction(root, executionId, () => commitActionCommand(action), run => runGitCommitAction(root, action, run));
  }

  private runIntegrationAction(root: string, executionId: string | undefined, preview: () => string[],
    action: (run: (args: string[]) => Promise<GitCommandRecord>) => Promise<GitIntegrationResult>) {
    return this.serialize(root, async () => {
      let started = false;
      try {
        return await action(args => {
          started = true;
          return this.runWorkingTreeCommand(root, args, true, executionId);
        });
      } catch (error) {
        if (executionId && !started) {
          const reason = error instanceof Error ? error.message : String(error);
          await this.commands.rejected(root, formatGitCommand(preview()), 'Command did not start. ' + reason, {executionId});
        }
        throw error;
      }
    });
  }

  async stashAction(root:string,action:GitStashAction) {
    return this.serialize(root,()=>applyStashAction(root,action,(args,detect)=>this.runWorkingTreeCommand(root,args,detect)));
  }

  private async runWorkingTreeCommand(root:string,args:string[],detectConflicts:boolean,executionId?:string) {
    const unmerged=async()=>(await git(root,['ls-files','--unmerged','-z'])).toString().split('\0').filter(Boolean);
    return this.record(root,formatGitCommand(args),'manual',async record=>{
      const before=detectConflicts?new Set(await unmerged()):null;
      const succeeded=await this.execute(root,args,output=>{
        record.output=output;
        this.commands.publish(record);
      },{GIT_EDITOR:'true',GIT_SEQUENCE_EDITOR:'true',GIT_MERGE_AUTOEDIT:'no',GIT_LITERAL_PATHSPECS:'0',LC_ALL:'C'});
      const created=before && (await unmerged()).some(entry=>!before.has(entry));
      if(created)record.status='Conflict';
      else if(!succeeded)record.status='Failed';
    }, {execution: executionId ? {executionId} : undefined});
  }

  private async run(root: string, args: string[], source: GitCommandSource, options?: CommandOptions) {
    return this.runCommands(root, [args], source, options);
  }

  private runCommands(root: string, commands: string[][], source: GitCommandSource, options: CommandOptions = {}) {
    const names = commands.map(formatGitCommand);
    return this.record(root,names.join(' && '),source,async record=>{
      for (const [index, args] of commands.entries()) {
        const step = record.steps?.[index];
        if (step) {
          step.status = 'Running';
          this.commands.publish(record);
          await this.commands.checkpoint();
        }
        const succeeded = await this.execute(options.cwd ?? root, args, output => {
          if (step) step.output = output;
          record.output = record.steps ? record.steps.map(item => item.output).filter(Boolean).join('\n') : output;
          this.commands.publish(record);
        });
        if (step) step.status = succeeded ? 'Succeeded' : 'Failed';
        if (!succeeded) { record.status = 'Failed'; break; }
      }
    }, {
      execution: options.execution,
      started: record => {
        if (options.showSteps) record.steps = names.map(command => ({command, output: '', status: 'Not run'}));
        options.started?.(record);
      },
    });
  }

  async changeChunk(root:string,edit:()=>Promise<void>){
    await this.serialize(root,async()=>requireSuccess(await this.record(root,chunkCommand,'manual',edit)));
  }

  private async record(root:string, command:string, source:GitCommandSource, work:(record:GitCommandRecord)=>Promise<void>,
    options: CommandOptions = {}) {
    const record=await this.commands.start(root,command,source,options.execution);
    options.started?.(record);
    try {
      await this.commands.checkpoint();
      await work(record);
      if (record.status === 'Running') record.status = 'Succeeded';
    } catch (error) {
      record.status = 'Failed';
      const message = error instanceof Error ? error.message : String(error);
      record.output += (record.output ? '\n' : '') + message;
      const interrupted = record.steps?.find(step => step.status === 'Running');
      if (interrupted) { interrupted.status = 'Failed'; interrupted.output += message; }
    }
    record.finishedAt = Date.now();
    this.commands.publish(record);
    await this.commands.checkpoint();
    return record;
  }

  private async execute(root: string, args: string[], onOutput: (text: string) => void, env?:NodeJS.ProcessEnv) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let output = '';
    let overwriteLine = false;
    const publish = () => {
      onOutput(concealGitCredentials(output));
      timer = undefined;
    };
    try {
      const exitCode = await new Promise<number | null>((resolve, reject) => {
        // Git normally hides transfer progress when stderr is a pipe.
        const transfer = ['fetch', 'pull', 'push'].includes(args[0]);
        const command = transfer ? [args[0], '--progress', ...args.slice(1)] : args;
        const child = spawn('git', ['-c', 'core.quotePath=false', ...command], {
          cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: '1', ...env },
        });
        for (const stream of [child.stdout, child.stderr]) {
          stream.setEncoding('utf8');
          stream.on('data', (chunk: string) => {
            // Git redraws transfer percentages with CR; keep the current line
            // visible until more text replaces it, including across chunks.
            for (const part of chunk.split(/([\r\n])/)) {
              if (!part) continue;
              if (part === '\r') {
                overwriteLine = true;
              } else {
                if (overwriteLine && part !== '\n') output = output.slice(0, output.lastIndexOf('\n') + 1);
                output += part;
                overwriteLine = false;
              }
            }
            timer ??= setTimeout(publish, 40);
          });
        }
        child.once('error', reject);
        child.once('close', resolve);
      });
      if (exitCode !== 0 && !output.trim()) output = 'Git exited with code ' + exitCode + '.';
      return exitCode === 0;
    } catch (error) {
      output += (output ? '\n' : '') + (error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      clearTimeout(timer);
      publish();
    }
  }
}
