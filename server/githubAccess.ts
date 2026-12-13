import type {GitHubAuth} from './githubAuth';
import {isGitHubRepositoryName} from './githubRepository';

const settings = 'https://github.com/settings/installations';
const pageLimit = 20;

export async function githubAccessUrl(auth: Pick<GitHubAuth, 'get'>, repo?: string): Promise<string> {
  if (!isGitHubRepositoryName(repo)) return settings;
  const owner = repo.split('/')[0].toLowerCase();
  let slug = 'revu-desktop';
  let seen = 0;
  try {
    // A GitHub App user token scopes this endpoint to installations of that app.
    for (let page = 1; page <= pageLimit; page++) {
      const response = await auth.get('/user/installations?per_page=100&page=' + page);
      if (!response.ok) return settings;
      const {installations, total_count: count} = await response.json();
      if (!Array.isArray(installations) || (count !== undefined && (!Number.isSafeInteger(count) || count < 0))) return settings;
      seen += installations.length;
      for (const item of installations) {
        if (item.app_slug != null) {
          if (typeof item.app_slug !== 'string' || !/^[a-z\d][a-z\d-]*$/i.test(item.app_slug)) return settings;
          slug = item.app_slug;
        }
        const login = item.account?.login;
        if (typeof login !== 'string' || !login) return settings;
        if (login.toLowerCase() !== owner) continue;
        if (!Number.isSafeInteger(item.id) || item.id <= 0) return settings;
        const type = item.target_type ?? item.account.type;
        if (type !== 'User' && type !== 'Organization') return settings;
        // Generate the destination here. Never hand a URL from the response to shell.openExternal.
        const root = type === 'User' ? settings : 'https://github.com/organizations/' + login + '/settings/installations';
        return root + '/' + item.id;
      }
      if (!response.headers.get('link')?.includes('rel="next"') && (count === undefined || seen >= count)) {
        return 'https://github.com/apps/' + slug + '/installations/new';
      }
      if (!installations.length) return settings;
    }
  } catch {
    return settings;
  }
  return settings;
}
