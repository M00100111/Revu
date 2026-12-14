import {setTimeout as delay} from 'node:timers/promises';
import {githubPushWindow, type GitHubBranch, type GitHubPush} from '../shared/github';
import {checkSha} from './githubApi';

type Get = (path: string) => Promise<Response>;

// Keep the delay outside the panels so switching from Git to Code cannot lose the refresh.
export function createPushRefresh(refresh: (repo: string) => void) {
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  return {
    schedule(repos: Iterable<string>, completedAt: number) {
      for (const repo of repos) {
        const key = repo.toLowerCase();
        clearTimeout(pending.get(key));
        pending.set(key, setTimeout(() => {
          pending.delete(key);
          refresh(repo);
        }, Math.max(0, completedAt + 3000 - Date.now())));
      }
    },
    dispose() {
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
    }
  };
}

interface Activity {
  id: string;
  ref: string;
  after: string;
  actor?: {login: string};
  timestamp?: string;
  activity_type?: string;
  pusher?: {login: string};
  pushed_at?: string;
  push_type?: string;
}

function validBranch(name: string) {
  return typeof name === 'string' && name !== '@' && !name.startsWith('-') && !name.endsWith('.') &&
    !name.includes('..') && !name.includes('@{') && !/[\x00-\x20\x7f~^:?*\[\\]/.test(name) &&
    name.split('/').every(part => part && !part.startsWith('.') && !part.endsWith('.lock'));
}

function ownPushes(text: string, login: string, now: number) {
  // GitHub may send IDs larger than Number.MAX_SAFE_INTEGER. Preserve the original digits for dismissal.
  const rows: Activity[] = JSON.parse(text, (key, value, context?: {source?: string}) =>
    key === 'id' && typeof value === 'number' ? context?.source ?? String(value) : value);
  const latest = new Map<string, GitHubPush>();
  for (const row of rows) {
    // Support both the activity schema and the push format in GitHub's example response.
    const actor = row?.actor?.login ?? row?.pusher?.login;
    const type = row?.activity_type ?? row?.push_type;
    if (typeof actor !== 'string' || actor.toLowerCase() !== login.toLowerCase() ||
        !['push', 'force_push', 'branch_creation', 'normal', 'force', 'create'].includes(type ?? '') ||
        typeof row.ref !== 'string' || !row.ref.startsWith('refs/heads/')) continue;
    const branch = row.ref.slice('refs/heads/'.length);
    const pushedAt = row.timestamp ?? row.pushed_at;
    if (typeof pushedAt !== 'string' || typeof row.id !== 'string' || !row.id || typeof row.after !== 'string') continue;
    const time = Date.parse(pushedAt);
    if (!Number.isFinite(time) || now - time >= githubPushWindow || time > now) continue;
    const previous = latest.get(branch);
    if (!previous || Date.parse(previous.pushedAt) < time) {
      latest.set(branch, {branch, sha: row.after, pushedAt, id: row.id});
    }
  }
  return [...latest.values()].sort((a, b) => Date.parse(b.pushedAt) - Date.parse(a.pushedAt));
}

export async function getRecentPushes(get: Get, repo: string, login: string | undefined, defaultBranch: string,
  branches: GitHubBranch[], isAhead: (base: string, head: string) => Promise<boolean>, startedAt?: number) {
  if (!login || !validBranch(defaultBranch)) return [];
  // Share the branch snapshot with the Code view. Ignore deleted branches and superseded pushes.
  const tips = new Map(branches.map(({name, sha}) => [name, checkSha(sha)]));
  const base = tips.get(defaultBranch);
  if (!base || tips.size < 2) return [];
  const owner = repo.split('/')[0];
  const args = new URLSearchParams({actor: login, time_period: 'day', per_page: '100', direction: 'desc'});
  // Activity timestamps have second precision. Do not attach an older push to a no-op Git command.
  const since = startedAt === undefined ? 0 : Math.floor(startedAt / 1000) * 1000;
  const matchingActivity = async () => {
    const events = await get('/activity?' + args);
    return ownPushes(await events.text(), login, Date.now()).filter(({branch, sha, pushedAt}) =>
      Date.parse(pushedAt) >= since && validBranch(branch) && branch !== defaultBranch && tips.get(branch) === sha && base !== sha);
  };
  let candidates = await matchingActivity();
  // A just-completed push can take a moment to appear. Code refreshes never poll here.
  if (startedAt !== undefined && !candidates.length) {
    await delay(900);
    candidates = await matchingActivity();
  }
  const suggestions: GitHubPush[] = [];
  // Bound optional requests on busy repositories. A draft PR is also in the open state.
  for (const push of candidates.slice(0, 6)) {
    const params = new URLSearchParams({state: 'open', head: owner + ':' + push.branch, per_page: '1'});
    const pulls = await (await get('/pulls?' + params)).json();
    if (!Array.isArray(pulls) || pulls.length) continue;
    if (await isAhead(base, push.sha)) suggestions.push(push);
    if (suggestions.length === 2) break;
  }
  return suggestions;
}
