import {git} from './git';

export const isFullObjectId = (value:unknown):value is string =>
  typeof value==='string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);

export async function gitCommitObject(root:string,sha:string) {
  if (!isFullObjectId(sha)) throw new Error('Select a valid commit from History.');
  const [id,shortSha,parents,shortParents]=(await git(root,[
    'log','-1','--no-show-signature','--format=%H%x00%h%x00%P%x00%p',sha,'--',
  ])).toString().replace(/\r?\n$/,'').split('\0');
  if(id!==sha||shortParents===undefined)throw new Error('The selected commit is unavailable.');
  return {sha,shortSha,parents:parents?parents.split(' '):[],shortParents:shortParents?shortParents.split(' '):[]};
}

export async function commitParents(root:string,sha:string) {
  return (await gitCommitObject(root,sha)).parents;
}
