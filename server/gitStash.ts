import type {GitCommandRecord} from '../shared/gitPage';
import {stashArguments, type GitStashAction, type GitStashEntry, type GitStashFile} from '../shared/gitStash';
import {git} from './git';
import {changedEntries,fileSnapshot} from './gitCommitPreview';

export async function listStashes(root: string): Promise<GitStashEntry[]> {
  const listing = await git(root, ['stash', 'list', '--no-color', '--no-decorate', '--no-notes', '--no-show-signature', '-z', '--format=%H%x00%gs']);
  const fields = listing.toString().split('\0');
  const entries: GitStashEntry[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const subject=fields[i+1];
    const message=subject.replace(/^On [^:]+: /, '');
    entries.push({index:entries.length,sha:fields[i],message,note:subject.startsWith('WIP on ')?undefined:message});
  }
  return entries;
}

const diffOptions = ['--no-color', '--no-ext-diff', '--no-textconv', '--no-renames'];
const listOptions = ['--name-status', '-z'];

function namedFiles(result: Buffer): GitStashFile[] {
  const fields = result.toString().split('\0');
  const files: GitStashFile[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) files.push({status: fields[i], path: fields[i+1]});
  return files;
}

// The stash commit contains the saved worktree, its second parent the saved
// index, and its optional third parent the otherwise untracked files.
async function stashTrees(root: string, sha: string) {
  if (!(await listStashes(root)).some(entry => entry.sha === sha)) throw new Error('This stash entry is no longer available.');
  const parents = (await git(root, ['rev-list', '--parents', '-1', sha, '--'])).toString().trim().split(' ');
  if (parents.length < 3) throw new Error('This entry is not a valid stash.');
  const tracked = ['diff', ...diffOptions, parents[1], sha];
  const index = ['diff', ...diffOptions, parents[1], parents[2]];
  const untracked = parents[3] ? ['diff-tree', '--root', '--no-commit-id', '-r', ...diffOptions, parents[3]] : null;
  return {tracked, index, untracked,parents};
}

export async function stashFiles(root: string, sha: string): Promise<GitStashFile[]> {
  const {tracked, index, untracked} = await stashTrees(root, sha);
  const list = async (args: string[]) => namedFiles(await git(root, [...args, ...listOptions, '--']));
  const [workFiles, indexFiles, newFiles] = await Promise.all([list(tracked), list(index), untracked ? list(untracked) : []]);
  const files = new Map(workFiles.map(file => [file.path, file]));
  for (const file of indexFiles) if (!files.has(file.path)) files.set(file.path, file);
  for (const file of newFiles) files.set(file.path, {path: file.path, status: files.has(file.path) ? 'M' : file.status});
  return [...files.values()].sort((a, b) => a.path.localeCompare(b.path));
}

export async function stashDiff(root: string, sha: string, path: string): Promise<string> {
  if (typeof path !== 'string' || !path || path.includes('\0')) throw new Error('Invalid stash file.');
  const {tracked, index, untracked} = await stashTrees(root, sha);
  const patch = async (args: string[]) => (await git(root, [...args, '--patch', '--', path])).toString();
  const [workPatch, newPatch] = await Promise.all([patch(tracked), untracked ? patch(untracked) : '']);
  // A staged edit can have been undone on disk before the stash was made.
  return workPatch + newPatch || await patch(index);
}

export async function stashFilePreview(root:string,sha:string,path:string){
  if(typeof path!=='string'||!path||path.includes('\0'))throw new Error('Invalid stash file.');
  const {parents}=await stashTrees(root,sha);
  const change=async (from:string|null,to:string)=>
    (await changedEntries(root,{parentSha:from,sha:to},path)).find(row=>row.path===path);
  const [work,untracked]=await Promise.all([change(parents[1],sha),parents[3]?change(null,parents[3]):undefined]);
  // A staged deletion and an untracked replacement may share the same path.
  const entry=untracked?{...untracked,before:work?.before??null}:work??await change(parents[1],parents[2]);
  if(!entry)throw new Error('This file has no changes in the selected stash.');
  return fileSnapshot(root,entry);
}

type RunStash = (args: string[], detectConflicts: boolean) => Promise<GitCommandRecord>;

export async function applyStashAction(root: string, action: GitStashAction, run: RunStash): Promise<'Succeeded'|'Conflict'> {
  if (!action || typeof action !== 'object') throw new Error('Invalid stash action.');
  switch (action.type) {
    case 'create':
      if (typeof action.message !== 'string' || action.message.includes('\0') || typeof action.includeUntracked !== 'boolean')
        throw new Error('Invalid stash options.');
      break;
    case 'clear': {
      const entries = await listStashes(root);
      if (!entries.length || !Array.isArray(action.shas) || entries.length !== action.shas.length ||
          entries.some((entry, i) => entry.sha !== action.shas[i]))
        throw new Error('The stash list changed. Close this dialog and review the current entries.');
      break;
    }
    case 'pop': case 'apply': case 'drop': {
      const entries = await listStashes(root);
      if (!Number.isInteger(action.index) || !entries[action.index] || entries[action.index].sha !== action.sha)
        throw new Error('This stash entry changed. Close this dialog and select it again.');
      break;
    }
    default: throw new Error('Unknown stash action.');
  }
  const restoring = action.type === 'pop' || action.type === 'apply';
  const record = await run(stashArguments(action), restoring);
  if (record.status === 'Succeeded' || (restoring && record.status === 'Conflict')) return record.status;
  throw new Error(record.output.trim() || 'The stash command failed.');
}
