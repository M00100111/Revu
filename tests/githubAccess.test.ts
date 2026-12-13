import assert from 'node:assert/strict';
import test from 'node:test';
import {githubAccessUrl} from '../server/githubAccess';

const settings = 'https://github.com/settings/installations';
const install = 'https://github.com/apps/revu-desktop/installations/new';
const org = 'https://github.com/organizations/Team/settings/installations/345';
const account = {id: 123, app_slug: 'revu-desktop', account: {login: 'Owner'}, target_type: 'User', html_url: settings + '/123'};
const team = {...account, id: 345, account: {login: 'Team'}, target_type: 'Organization', html_url: org};
const response = (...installations: unknown[]) => ({get: async () => Response.json({installations, total_count: installations.length})});

test('manage access uses the matching Revu installation for personal or organization repositories', async () => {
  const auth = response(team, account);
  assert.equal(await githubAccessUrl(auth, 'owner/repo'), settings + '/123');
  assert.equal(await githubAccessUrl(auth, 'TEAM/repo'), org);
  assert.equal(await githubAccessUrl(auth, 'new-owner/repo'), install);
  assert.equal(await githubAccessUrl(response(), 'owner/repo'), install);
  const renamed = response({...account, app_slug: 'revu-renamed'});
  assert.equal(await githubAccessUrl(renamed, 'owner/repo'), settings + '/123');
  assert.equal(await githubAccessUrl(renamed, 'team/repo'), 'https://github.com/apps/revu-renamed/installations/new');
});

test('manage access follows pagination using only fixed API paths', async () => {
  const paths: string[] = [];
  const auth = {get: async (path: string) => {
    paths.push(path);
    return paths.length === 1
      ? Response.json({installations: [account], total_count: 2}, {headers: {link: '<https://example.com/>; rel="next"'}})
      : Response.json({installations: [team], total_count: 2});
  }};
  assert.equal(await githubAccessUrl(auth, 'team/project'), org);
  assert.deepEqual(paths, ['/user/installations?per_page=100&page=1', '/user/installations?per_page=100&page=2']);
});

test('manage access does not trust response destinations or indeterminate installation metadata', async () => {
  for (const html_url of ['https://github.com.example.com/settings/installations/123',
    settings + '/123?next=untrusted', settings + '/124', 'file:///unsafe']) {
    assert.equal(await githubAccessUrl(response({...account, html_url}), 'owner/repo'), settings + '/123');
  }
  for (const fields of [
    {app_slug: '../../other'},
    {id: '../other'}, {id: 0}, {target_type: 'Unknown'}, {account: null}
  ]) {
    assert.equal(await githubAccessUrl(response({...account, ...fields}), 'owner/repo'), settings);
  }
});

test('an endless pagination link stops safely without assuming the app is missing', async () => {
  let requests = 0;
  const auth = {get: async () => {
    requests++;
    return Response.json({installations: [account]}, {headers: {link: '<https://example.com/>; rel="next"'}});
  }};
  assert.equal(await githubAccessUrl(auth, 'team/repo'), settings);
  assert.equal(requests, 20);
});

test('missing or invalid repository names skip the API and failures use general installation settings', async () => {
  let requests = 0;
  const auth = {get: async () => { requests++; throw new Error('Offline'); }};
  for (const repo of [undefined, '', 'a/b/c', 'a/..', 'https://github.com/team/repo']) {
    assert.equal(await githubAccessUrl(auth, repo), settings);
  }
  assert.equal(requests, 0);
  assert.equal(await githubAccessUrl(auth, 'team/repo'), settings);
  assert.equal(requests, 1);
  for (const failed of [new Response(null, {status: 403}), Response.json({}), new Response('invalid')]) {
    assert.equal(await githubAccessUrl({get: async () => failed}, 'team/repo'), settings);
  }
});
