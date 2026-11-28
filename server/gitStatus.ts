import { constants } from 'node:fs';
import { lstat, open, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { gitCommitPageSize, type GitCommit, type GitStatus, type GitStatusFile } from '../shared/gitStatus';
import { git, currentHead } from './git';
import { inspectGitOperation } from './gitIntegration';
import { parseConflictBlocks } from '../shared/gitConflicts';
export { currentHead } from './git';
export { stagedPreview } from './gitChunks';

// A missing path resolves a delete/modify conflict. Binary files and symlinks
// have no editable marker blocks and can be explicitly staged at file level.
export async function checkConflictResolution(root:string,path:string) {
  const file=join(root,path);
  try {
    if(!(await lstat(file)).isFile())return;
    const resolved=await realpath(file);
    const inside=relative(root,resolved);
    if(inside==='..'||inside.startsWith('..'+sep)||isAbsolute(inside))throw new Error('File is outside the repository.');
    const content=await readFile(resolved);
    if(!content.includes(0) && parseConflictBlocks(content.toString('utf8').replace(/^\uFEFF/, '')).length)
      throw new Error('Resolve and save the conflict blocks in '+path+' before staging.');
  }catch(error){
    if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
  }
}

async function readAuthor(root: string) {
  const values = await git(root, ['config', '-z', '--get-regexp', '^user\\.(name|email)$'], [0, 1]);
  const author = { name: '', email: '' };
  for (const pair of values.toString('utf8').split('\0')) {
    if (pair.startsWith('user.name\n')) author.name = pair.slice('user.name\n'.length);
    if (pair.startsWith('user.email\n')) author.email = pair.slice('user.email\n'.length);
  }
  return author;
}

export async function repositoryStatus(root: string): Promise<GitStatus> {
  const [output, author, pending] = await Promise.all([
    git(root, ['status', '--porcelain=v2', '--branch', '--no-ahead-behind', '-z', '--untracked-files=all', '--no-renames']),
    readAuthor(root), inspectGitOperation(root),
  ]);
  const status: GitStatus = { head: null, staged: [], working: [], conflicts: [], author, operationInProgress: pending.inProgress, operation:pending.operation };
  function add(files: GitStatusFile[], code: string, path: string) {
    if (code !== '.') files.push({path, kind: code === 'A' ? 'A' : code === 'D' ? 'D' : 'M', untracked: false});
  }
  for (const row of output.toString('utf8').split('\0')) {
    if (row.startsWith('# branch.oid ')) {
      const oid = row.slice('# branch.oid '.length);
      status.head = oid === '(initial)' ? null : oid;
    } else if (row.startsWith('? ')) {
      status.working.push({ path: row.slice(2), kind: 'A', untracked: true });
    } else if (row.startsWith('1 ')) {
      const match = /^1 (..)(?: \S+){6} ([\s\S]+)$/.exec(row);
      if (!match) throw new Error('Invalid Git status entry.');
      add(status.staged, match[1][0], match[2]);
      add(status.working, match[1][1], match[2]);
    } else if (row.startsWith('u ')) {
      const match = /^u ..(?: \S+){8} ([\s\S]+)$/.exec(row);
      if (!match) throw new Error('Invalid unmerged Git status entry.');
      status.conflicts.push(match[1]);
    }
  }
  return status;
}

export async function basicCommits(root: string, skip = 0): Promise<GitCommit[]> {
  if (!Number.isSafeInteger(skip) || skip < 0) throw new Error('Invalid history offset.');
  const head = await currentHead(root);
  if (!head) return [];
  const output = await git(root, ['log', '--topo-order', '--no-show-signature', '-z', '--format=%H%x00%h%x00%s%x00%an%x00%cI',
    '--max-count=' + gitCommitPageSize, '--skip=' + skip, head, '--']);
  const fields = output.toString('utf8').split('\0');
  const commits: GitCommit[] = [];
  for (let i = 0; i + 4 < fields.length; i += 5) {
    commits.push({sha: fields[i], shortSha: fields[i + 1], subject: fields[i + 2], author: fields[i + 3], date: fields[i + 4]});
  }
  return commits;
}

// Each rule is rooted so similarly named files in other directories remain visible.
export async function ignoreFile(root: string, path: string) {
  if (/[\r\n]/.test(path)) throw new Error('Git ignore rules cannot contain a line break.');
  const rule = '/' + path.replace(/[\\*?\[\]]/g, '\\$&').replace(/ +$/, spaces => '\\ '.repeat(spaces.length));
  const ignorePath = join(root, '.gitignore');
  try {
    if (!(await lstat(ignorePath)).isFile()) throw new Error('.gitignore is not a regular file.');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const file = await open(ignorePath, constants.O_RDWR | constants.O_CREAT | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0));
  try {
    const [actual, entry] = await Promise.all([file.stat(), lstat(ignorePath)]);
    if (!entry.isFile() || actual.ino !== entry.ino || actual.dev !== entry.dev || actual.nlink !== 1)
      throw new Error('Cannot append to a linked .gitignore file.');
    const contents = await file.readFile();
    const newline = contents.includes(Buffer.from('\r\n')) ? '\r\n' : '\n';
    const separator = contents.length && contents.at(-1) !== 10 ? newline : '';
    await file.appendFile(separator + rule + newline, 'utf8');
  } finally { await file.close(); }
}
