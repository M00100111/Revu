import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parsePatch } from '../shared/review';
export class GitExitError extends Error {
  constructor(readonly code: number | null, readonly stderr: string) {
    super(stderr || 'Git failed: ' + code);
  }
}
export async function git(cwd: string, args: string[], allowed = [0], env?: NodeJS.ProcessEnv, input?: Buffer) {
  return new Promise<Buffer>((resolve, reject) => {
    const child = spawn('git', ['-c', 'core.quotePath=false', ...args], {
      cwd, windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_LITERAL_PATHSPECS: '1', ...env },
    });
    const output: Buffer[] = [], errors: Buffer[] = [];
    child.stdin.on('error', (error: NodeJS.ErrnoException) => { if (error.code !== 'EPIPE') reject(error); });
    child.stdin.end(input);
    child.stdout.on('data', chunk => output.push(chunk));
    child.stderr.on('data', chunk => errors.push(chunk));
    child.on('error', reject);
    child.on('close', code => allowed.includes(code ?? -1) ? resolve(Buffer.concat(output))
      : reject(new GitExitError(code, Buffer.concat(errors).toString('utf8'))));
  });
}
export async function currentHead(root: string) {
  return (await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD'], [0, 1])).toString().trim() || null;
}

export async function diff(before: string, after: string) {
  if (before === after) return [];
  const dir = await mkdtemp(join(tmpdir(), 'revu-diff-'));
  try {
    await Promise.all([writeFile(join(dir, 'a'), before), writeFile(join(dir, 'b'), after)]);
    const patch = await git(dir, ['diff', '--no-index', '--no-color', '--no-ext-diff',
      '--no-textconv', '--text', '--unified=0', '--', 'a', 'b'], [0, 1]);
    return parsePatch(patch.toString('utf8'), before, after);
  } finally { await rm(dir, { recursive: true, force: true }); }
}
