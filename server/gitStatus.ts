import { constants } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { isKnownBinaryCodePath } from '../shared/codeSource';
import { gitCommitPageSize, type GitCommit, type GitStagedPreview, type GitStatus, type GitStatusFile } from '../shared/gitStatus';
import { git } from './git';
import { decode } from './workspace';

export async function currentHead(root: string) {
  return (await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD'], [0, 1])).toString().trim() || null;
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

const operationMarkers = new Set(['MERGE_HEAD', 'REVERT_HEAD', 'CHERRY_PICK_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer']);

async function operationInProgress(root: string) {
  const directory = (await git(root, ['rev-parse', '--absolute-git-dir'])).toString().replace(/\r?\n$/, '');
  return (await readdir(directory)).some(name => operationMarkers.has(name));
}

export async function repositoryStatus(root: string): Promise<GitStatus> {
  const [output, author, pending] = await Promise.all([
    git(root, ['status', '--porcelain=v2', '--branch', '--no-ahead-behind', '-z', '--untracked-files=all', '--no-renames']),
    readAuthor(root), operationInProgress(root),
  ]);
  const status: GitStatus = { head: null, staged: [], working: [], conflicts: [], author, operationInProgress: pending };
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

export async function stagedPreview(root: string, path: string): Promise<GitStagedPreview> {
  if (!path || typeof path !== 'string' || isAbsolute(path) || path.includes('\0') ||
      path.split(process.platform === 'win32' ? /[\\/]/ : '/').some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')) {
    throw new Error('Invalid repository file path.');
  }
  const [patch, indexed] = await Promise.all([
    git(root, ['diff', '--cached', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--', path]),
    git(root, ['ls-files', '--stage', '-z', '--', path]),
  ]);
  let blob = indexed.toString().split('\0').map(row => /^(\d+) ([0-9a-f]+) 0\t([\s\S]+)$/.exec(row))
    .find(match => match && match[3] === path);
  if (!blob && indexed.length) return {text: '', patch: '', reason: 'No staged file version is available.'};
  if (!blob) {
    const head = await currentHead(root);
    if (head) {
      const tree = await git(root, ['ls-tree', '-z', head, '--', path]);
      blob = /^(\d+) \w+ ([0-9a-f]+)\t([^\0]+)\0$/.exec(tree.toString());
    }
  }
  const diffText = patch.toString('utf8');
  if (!blob) return { text: '', patch: diffText };
  if (!['100644', '100755', '120000'].includes(blob[1])) return {text: '', patch: diffText, reason: 'Unsupported file type.'};
  const file = decode(await git(root, ['cat-file', 'blob', blob[2]]), { knownBinary: isKnownBinaryCodePath(path) });
  // Mixed line endings restrict editing, but the immutable blob is still readable.
  return { text: file.text, patch: diffText, reason: file.text ? undefined : file.reason };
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
