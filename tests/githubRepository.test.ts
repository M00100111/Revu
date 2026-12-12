import assert from 'node:assert/strict';
import test from 'node:test';
import {getGitHubRepository} from '../server/githubApi';
import {githubRemotes} from '../server/githubRepository';
import {selectGitHubRemote} from '../shared/github';

test('GitHub remotes accept HTTPS, SCP and SSH, strip credentials and group aliases by repository', () => {
  const remotes = githubRemotes({userName: '', email: '', remotes: [
    {name: 'Revu', url: 'https://user:secret@github.com/Example/Revu.git'},
    {name: 'fork', url: 'git@github.com:me/revu.git'},
    {name: 'origin', url: 'ssh://git@github.com/ME/Revu/'},
    {name: 'other', url: 'https://gitlab.com/user/repo.git'},
    {name: 'wrong', url: 'https://github.com.example.com/user/repo.git'},
    {name: 'nested', url: 'https://github.com/user/repo/tree/main'},
    {name: 'local', url: '../revu'}
  ]});
  assert.deepEqual(remotes, [{name: 'Revu', fullName: 'Example/Revu'}, {name: 'origin', fullName: 'ME/Revu'}]);
  assert.equal(selectGitHubRemote(remotes, null)?.name, 'origin');
  assert.equal(selectGitHubRemote(remotes, 'example/revu')?.name, 'Revu');
  assert.equal(selectGitHubRemote(remotes.slice(0, 1), 'ME/Revu')?.name, 'Revu');
  assert.equal(selectGitHubRemote([], null), undefined);
});

test('repository metadata follows the canonical name and excludes unrelated response fields', async () => {
  const auth = {get: async (path: string) => {
    assert.equal(path, '/repos/owner/revu');
    return Response.json({id: 9, full_name: 'Owner/Revu', visibility: 'private', default_branch: 'trunk', permissions: {}});
  }};
  assert.deepEqual(await getGitHubRepository(auth, 'owner/revu'), {
    status: 'ready', repository: {
      id: 9, fullName: 'Owner/Revu', owner: 'Owner', name: 'Revu', defaultBranch: 'trunk',
      visibility: 'private', htmlUrl: 'https://github.com/Owner/Revu'
    }
  });
  await assert.rejects(getGitHubRepository(auth, 'owner/..'), /Invalid GitHub repository/);
});

test('repository access failures and API limits use distinct states', async () => {
  for (const [status, expected] of [[404, 'inaccessible'], [403, 'inaccessible'], [429, 'limited'], [503, 'offline']] as const) {
    const result = await getGitHubRepository({get: async () => new Response(null, {status})}, 'owner/repo');
    assert.equal(result.status, expected);
  }
  const limited = {get: async () => new Response(null, {status: 403, headers: {'x-ratelimit-remaining': '0'}})};
  assert.equal((await getGitHubRepository(limited, 'owner/repo')).status, 'limited');
});
