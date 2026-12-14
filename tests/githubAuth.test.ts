import assert from 'node:assert/strict';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {GitHubAuth} from '../server/githubAuth';
import type {GitHubAuthState} from '../shared/githubAuth';

const device = {user_code: 'ABCD-EFGH', device_code: 'private-code', interval: 0.01, expires_in: 60};
const tokens = {access_token: 'private-access', refresh_token: 'private-refresh', expires_in: 28800};
const user = {login: 'octocat', name: null, avatar_url: 'https://avatars.githubusercontent.com/u/1'};

function fixture(responses: unknown[]) {
  const changes: GitHubAuthState[] = [];
  const calls: string[] = [];
  let saved: {accessToken: string; refreshToken: string; expiresAt: number} | null = null;
  const host: ConstructorParameters<typeof GitHubAuth>[0] = {
    read: async () => saved,
    save: async session => { saved = session; },
    remove: () => { saved = null; },
    copy: code => calls.push('copy ' + code),
    openBrowser: async () => { calls.push('open'); },
    changed: state => changes.push(state),
    async request(url, options) {
      const body = new URLSearchParams(String(options.body));
      calls.push(body.get('grant_type') ?? url);
      return Response.json(await responses.shift());
    }
  };
  async function waitFor(status: GitHubAuthState['status']) {
    for (let i = 0; i < 100; i++) {
      if (changes.at(-1)?.status === status) return;
      await delay(10);
    }
    assert.fail('Expected ' + status + ', got ' + changes.at(-1)?.status);
  }
  return {host, calls, changes, waitFor};
}

test('GitHub connects once, keeps credentials in the main process and rotates the saved pair on restore', async t => {
  const {host, calls, changes, waitFor} = fixture([device, {error: 'authorization_pending'}, tokens, user,
    {...tokens, access_token: 'rotated', refresh_token: 'new-refresh'}, user]);
  const auth = new GitHubAuth(host);
  t.after(() => auth.dispose());
  await auth.run('status');
  await waitFor('signedOut');
  await Promise.all([auth.run('connect'), auth.run('connect')]);
  await waitFor('connected');
  assert.deepEqual(calls.slice(0, 3), ['https://github.com/login/device/code', 'copy ABCD-EFGH', 'open']);
  assert.equal(calls.length, 6);
  assert.doesNotMatch(JSON.stringify(changes), /private-/);
  const session = (await host.read())!;
  assert.equal(session.refreshToken, tokens.refresh_token);
  auth.dispose();
  session.expiresAt = Date.now() - 1;
  const restored = new GitHubAuth(host);
  t.after(() => restored.dispose());
  await restored.run('status');
  await waitFor('connected');
  assert.equal(calls.at(-2), 'refresh_token');
  assert.equal((await host.read())?.refreshToken, 'new-refresh');
  await restored.run('signOut');
  assert.equal(await host.read(), null);
});

test('a Git push can restore a saved account without starting device authorization', async t => {
  const {host, calls} = fixture([user]);
  host.read = async () => ({accessToken: 'saved', refreshToken: 'refresh', expiresAt: Date.now() + 3600000});
  const auth = new GitHubAuth(host);
  t.after(() => auth.dispose());
  assert.deepEqual(await Promise.all([auth.restoreViewer(), auth.restoreViewer()]), [user.login, user.login]);
  assert.equal(await auth.restoreViewer(), user.login);
  await auth.run('signOut');
  assert.equal(await auth.restoreViewer(), undefined);
  assert.deepEqual(calls, ['https://api.github.com/user']);
});

test('GraphQL and REST comments reuse the GitHub session and reject requests after sign out', async t => {
  const {host, waitFor} = fixture([device, tokens, user]);
  const auth = new GitHubAuth(host);
  t.after(() => auth.dispose());
  await auth.run('status');
  await waitFor('signedOut');
  await auth.run('connect');
  await waitFor('connected');
  const query = 'query Test { viewer { login } }';
  host.request = async (url, options) => {
    assert.equal(url, 'https://api.github.com/graphql');
    assert.equal(options.method, 'POST');
    assert.equal(new Headers(options.headers).get('authorization'), 'Bearer ' + tokens.access_token);
    assert.deepEqual(JSON.parse(String(options.body)), {query, variables: {}});
    return Response.json({data: {}});
  };
  await auth.graphql(query, {});
  const path = '/repos/owner/repo/pulls/5/comments';
  const data = {body: 'Review', path: 'index.ts', line: 3};
  host.request = async (url, options) => {
    const headers = new Headers(options.headers);
    assert.equal(url, 'https://api.github.com' + path);
    assert.equal(options.method, 'POST');
    assert.equal(headers.get('authorization'), 'Bearer ' + tokens.access_token);
    assert.equal(headers.get('content-type'), 'application/json');
    assert.equal(headers.get('accept'), 'application/vnd.github+json');
    assert.deepEqual(JSON.parse(String(options.body)), data);
    return Response.json({id: 1});
  };
  await auth.post(path, data);
  await assert.rejects(auth.post('https://example.com/', data), /Invalid GitHub API URL/);
  await auth.run('signOut');
  await assert.rejects(auth.graphql(query, {}), /disconnected/);
  await assert.rejects(auth.post(path, data), /disconnected/);
});

test('cancelling a GitHub connection discards a late profile response', async () => {
  let finish!: (profile: typeof user) => void;
  const pending = new Promise<typeof user>(resolve => { finish = resolve; });
  const {host, calls, waitFor} = fixture([device, tokens, pending]);
  const auth = new GitHubAuth(host);
  await auth.run('status');
  await waitFor('signedOut');
  await auth.run('connect');
  await waitFor('waiting');
  for (let i = 0; i < 100 && calls.at(-1) !== 'https://api.github.com/user'; i++) await delay(5);
  assert.equal(calls.at(-1), 'https://api.github.com/user');
  await auth.run('cancel');
  finish(user);
  await delay(10);
  assert.equal((await auth.run('status')).status, 'signedOut');
  assert.equal(await host.read(), null);
});

test('declined and expired GitHub codes allow reconnecting without saving credentials', async () => {
  const {host, waitFor, changes} = fixture([device, {error: 'access_denied'}, device, {error: 'expired_token'}]);
  const auth = new GitHubAuth(host);
  await auth.run('status');
  await waitFor('signedOut');
  for (const message of [/declined/, /expired/]) {
    await auth.run('connect');
    await waitFor('signedOut');
    assert.match(JSON.stringify(changes.at(-1)), message);
    assert.equal(await host.read(), null);
  }
});
