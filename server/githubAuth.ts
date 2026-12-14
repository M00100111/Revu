import {setTimeout as delay} from 'node:timers/promises';
import type {GitHubAuthAction, GitHubAuthState} from '../shared/githubAuth';

const clientId = 'Iv23liRgp51uPR4ALwtO';
const tokenUrl = 'https://github.com/login/oauth/access_token';
const deviceUrl = 'https://github.com/login/device/code';
const userUrl = 'https://api.github.com/user';

interface Credentials {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

interface GitHubHost {
  request(url: string, options: RequestInit): Promise<Response>;
  read(): Promise<Credentials | null>;
  save(credentials: Credentials, signal: AbortSignal): Promise<void>;
  remove(): void;
  copy(code: string): void;
  openBrowser(): Promise<void>;
  changed(state: GitHubAuthState): void;
}

class AuthError extends Error {}
class SessionExpired extends AuthError {}

const expired = 'This code expired. Connect again to get a new code.';
const reconnect = 'Your GitHub session expired. Connect again to continue.';

function credentials(data: Record<string, unknown>): Credentials {
  if (typeof data.access_token !== 'string' || !data.access_token ||
      typeof data.refresh_token !== 'string' || !data.refresh_token ||
      typeof data.expires_in !== 'number' || !(data.expires_in > 0)) {
    throw new AuthError('GitHub did not return valid credentials. Try again.');
  }
  return {accessToken: data.access_token, refreshToken: data.refresh_token,
    expiresAt: Date.now() + data.expires_in * 1000};
}

export class GitHubAuth {
  private state: GitHubAuthState = {status: 'checking'};
  private operation?: AbortController;
  private restoring?: Promise<void>;
  private renewal?: NodeJS.Timeout;
  private session?: Pick<Credentials, 'accessToken' | 'expiresAt'>;

  constructor(private host: GitHubHost) {}

  get viewerLogin() {
    return this.state.status === 'connected' ? this.state.login : undefined;
  }

  // A Git push can be the first GitHub operation after restarting Revu.
  async restoreViewer() {
    if (this.state.status === 'checking') {
      if (!this.operation) this.start(false);
      await this.restoring;
    }
    return this.viewerLogin;
  }

  private update(state: GitHubAuthState) {
    this.state = state;
    this.host.changed(state);
  }

  dispose() {
    this.session = undefined;
    this.restoring = undefined;
    this.operation?.abort();
    clearTimeout(this.renewal);
  }

  get(path: string) {
    return this.apiRequest(path);
  }

  post(path: string, data: Record<string, string | number>) {
    return this.apiRequest(path, JSON.stringify(data));
  }

  graphql(query: string, variables: Record<string, string | number>) {
    return this.apiRequest('/graphql', JSON.stringify({query, variables}));
  }

  private async apiRequest(path: string, body?: string) {
    const url = new URL(path, 'https://api.github.com');
    if (url.origin !== 'https://api.github.com') throw new Error('Invalid GitHub API URL.');
    const signal = this.operation?.signal;
    if (!this.session || !signal || this.state.status !== 'connected') throw new Error('GitHub is disconnected.');
    if (this.session.expiresAt <= Date.now()) {
      this.start(false);
      throw new Error('Refreshing GitHub credentials.');
    }
    const response = await this.host.request(url.href, {
      method: body ? 'POST' : 'GET',
      body,
      headers: {
        ...(body && {'Content-Type': 'application/json'}),
        ...(path === '/graphql' ? {Accept: 'application/json'} :
          {Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2026-03-10'}),
        Authorization: 'Bearer ' + this.session.accessToken,
      },
      credentials: 'omit',
      signal: AbortSignal.any([signal, AbortSignal.timeout(20000)])
    });
    signal.throwIfAborted();
    if (response.status === 401) this.clear(reconnect);
    return response;
  }

  async run(action: GitHubAuthAction) {
    const {status} = this.state;
    if (action === 'status' && status === 'checking' && !this.operation) this.start(false);
    if (action === 'connect' && status === 'signedOut') this.start(true);
    if (action === 'retry' && status === 'unavailable') this.start(false);
    if (action === 'cancel' && (status === 'waiting' || status === 'connecting')) {
      this.dispose();
      this.update({status: 'signedOut'});
    }
    if (action === 'signOut' && (status === 'connected' || status === 'unavailable')) {
      this.clear();
    }
    if (this.state.status === 'waiting') {
      if (action === 'openBrowser') await this.host.openBrowser();
      if (action === 'copyCode') this.host.copy(this.state.code);
    }
    return this.state;
  }

  private clear(message?: string) {
    this.dispose();
    try {
      this.host.remove();
      this.update({status: 'signedOut', message});
    } catch {
      this.update({status: 'unavailable', message: 'Could not remove saved credentials. Try signing out again.'});
    }
  }

  private start(connect: boolean) {
    this.dispose();
    this.operation = new AbortController();
    const {signal} = this.operation;
    this.update({status: connect ? 'connecting' : 'checking'});
    const pending = this.authenticate(connect, signal).catch(error => {
      if (signal.aborted) return;
      if (error instanceof SessionExpired) return this.clear(error.message);
      const message = error instanceof AuthError ? error.message : 'Could not access secure storage. Try again.';
      this.update({status: connect ? 'signedOut' : 'unavailable', message});
    });
    if (!connect) this.restoring = pending;
  }

  private async request(url: string, signal: AbortSignal, form?: Record<string, string>, token?: string) {
    const headers = new Headers({Accept: 'application/json'});
    if (form) headers.set('Content-Type', 'application/x-www-form-urlencoded');
    if (token) headers.set('Authorization', 'Bearer ' + token);
    try {
      const response = await this.host.request(url, {
        method: form ? 'POST' : 'GET', headers, credentials: 'omit', redirect: 'error',
        body: form && new URLSearchParams({client_id: clientId, ...form}).toString(),
        signal: AbortSignal.any([signal, AbortSignal.timeout(20000)])
      });
      if (response.status === 401 && token) throw new SessionExpired(reconnect);
      const data = await response.json();
      if (!data || (!response.ok && !data.error)) throw new Error();
      return data;
    } catch (error) {
      if (error instanceof AuthError) throw error;
      throw new AuthError('Could not reach GitHub. Check your connection and try again.');
    }
  }

  private async authorize(signal: AbortSignal) {
    const device = await this.request(deviceUrl, signal, {scope: 'offline_access'});
    signal.throwIfAborted();
    if (device.error === 'device_flow_disabled') throw new AuthError('Enable Device Flow in the GitHub App settings.');
    if (typeof device.device_code !== 'string' || typeof device.user_code !== 'string' ||
        !(device.expires_in > 0) || !(device.interval > 0)) {
      throw new AuthError('GitHub could not issue a sign-in code. Try again.');
    }
    const expiresAt = Date.now() + device.expires_in * 1000;
    const code: string = device.user_code;
    let interval = device.interval * 1000;
    let message: string | undefined;
    try { this.host.copy(code); }
    catch { message = 'Copy the code below before continuing.'; }
    this.update({status: 'waiting', code, message});
    void this.host.openBrowser().catch(() => {
      if (!signal.aborted && this.state.status === 'waiting') {
        this.update({status: 'waiting', code, message: 'Open github.com/login/device and enter this code.'});
      }
    });
    while (Date.now() < expiresAt) {
      await delay(Math.min(interval, expiresAt - Date.now()), undefined, {signal});
      if (Date.now() >= expiresAt) break;
      const result = await this.request(tokenUrl, signal, {
        device_code: device.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
      });
      if (result.error === 'authorization_pending') continue;
      if (result.error === 'slow_down') {
        interval += 5000;
        continue;
      }
      if (result.error === 'expired_token') break;
      if (result.error === 'access_denied') throw new AuthError('GitHub authorization was declined.');
      return credentials(result);
    }
    throw new AuthError(expired);
  }

  private async authenticate(connect: boolean, signal: AbortSignal) {
    let session = connect ? await this.authorize(signal) : await this.host.read();
    signal.throwIfAborted();
    if (!session) return this.update({status: 'signedOut'});
    const renew = session.expiresAt <= Date.now() + 60000;
    if (renew) {
      const data = await this.request(tokenUrl, signal, {grant_type: 'refresh_token', refresh_token: session.refreshToken});
      if (data.error === 'bad_refresh_token' || data.error === 'invalid_grant') throw new SessionExpired(reconnect);
      session = credentials(data);
      signal.throwIfAborted();
      // GitHub rotates both tokens. Persist the new pair before fetching the profile.
      await this.host.save(session, signal);
    }
    const user = await this.request(userUrl, signal, undefined, session.accessToken);
    signal.throwIfAborted();
    if (typeof user.login !== 'string') throw new AuthError('Could not load your GitHub profile. Try again.');
    if (connect) await this.host.save(session, signal);
    signal.throwIfAborted();
    this.session = {accessToken: session.accessToken, expiresAt: session.expiresAt};
    this.update({
      status: 'connected', login: user.login, name: typeof user.name === 'string' ? user.name : null,
      avatarUrl: typeof user.avatar_url === 'string' && user.avatar_url.startsWith('https://avatars.githubusercontent.com/')
        ? user.avatar_url : ''
    });
    this.renewal = setTimeout(() => this.start(false), Math.max(1000, session.expiresAt - Date.now() - 60000));
  }
}
