import type {GitHubRemote} from '../shared/github';
import type {GitRepositoryConfig} from '../shared/gitPage';

// Restrict requests to github.com. Never carry URL credentials into the UI or API.
function repositoryName(url: string) {
  const address = url.trim().replace(/^git@github\.com:/i, 'ssh://git@github.com/');
  if (!URL.canParse(address)) return;
  const parsed = new URL(address);
  if (parsed.hostname !== 'github.com' || !['https:', 'ssh:'].includes(parsed.protocol)) return;
  const fullName = parsed.pathname.slice(1).replace(/\/$/, '').replace(/\.git$/i, '');
  if (isGitHubRepositoryName(fullName)) return fullName;
}

export function isGitHubRepositoryName(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z\d][a-z\d-]*\/(?!\.{1,2}$)[a-z\d_.-]+$/i.test(value);
}

export function githubRemotes(config: GitRepositoryConfig): GitHubRemote[] {
  const unique = new Map<string, GitHubRemote>();
  for (const remote of config.remotes) {
    const fullName = repositoryName(remote.url);
    if (!fullName) continue;
    const key = fullName.toLowerCase();
    if (!unique.has(key) || remote.name === 'origin') {
      unique.set(key, {name: remote.name, fullName});
    }
  }
  return [...unique.values()];
}
