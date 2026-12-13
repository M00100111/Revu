import {pullCategories, pullSearch, type PullCommitPage, type PullFilter, type PullRequestItem, type PullRequestPage} from '../shared/githubPullRequests';

export type GraphQL = <T>(query: string, variables: Record<string, string | number>) => Promise<T>;
interface Count { totalCount: number }
interface PullNode {
  number: number;
  title: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  isDraft: boolean;
  authorAssociation: string;
  author: {login: string; avatarUrl: string} | null;
  totalCommentsCount: number | null;
}
interface List extends Count {
  nodes: PullNode[];
  pageInfo: {hasNextPage: boolean; endCursor: string | null};
}

const openCount = 'allOpen: pullRequests(first: 1, states: [OPEN]) { totalCount }';
const pullFields = `
  number title state isDraft authorAssociation totalCommentsCount
  author { login avatarUrl(size: 40) }`;
const rows = `
  pageInfo { hasNextPage endCursor }
  nodes {
    ... on PullRequest {
      ${pullFields}
    }
  }`;

function count(result: Count) {
  if (!Number.isSafeInteger(result?.totalCount) || result.totalCount < 0) throw new Error('Invalid pull request count');
  return result.totalCount;
}

export async function getOpenPullCount(graphql: GraphQL, repo: string) {
  const [owner, name] = repo.split('/');
  const data = await graphql<{repository: {allOpen: Count}}>(`query OpenPullCount($owner: String!, $name: String!) {
    repository(owner: $owner, name: $name) { ${openCount} }
  }`, {owner, name});
  return count(data.repository.allOpen);
}

function item(node: PullNode): PullRequestItem {
  if (!Number.isSafeInteger(node.number) || node.number <= 0 || typeof node.title !== 'string' ||
      !['OPEN', 'CLOSED', 'MERGED'].includes(node.state)) throw new Error('Invalid pull request');
  const avatar = node.author?.avatarUrl;
  return {
    number: node.number, title: node.title,
    status: node.state === 'MERGED' ? 'Merged' : node.state === 'CLOSED' ? 'Closed' : node.isDraft ? 'Draft' : 'Open',
    author: node.author?.login || 'ghost',
    avatar: avatar?.startsWith('https://avatars.githubusercontent.com/') ? avatar : undefined,
    owner: node.authorAssociation === 'OWNER',
    comments: node.totalCommentsCount ?? 0
  };
}

export async function getPullRequests(graphql: GraphQL, repo: string, filter: PullFilter, after?: string): Promise<PullRequestPage> {
  if (!filter || !Object.hasOwn(pullCategories, filter.category) || !['open', 'closed'].includes(filter.state) ||
      (after !== undefined && typeof after !== 'string')) throw new Error('Invalid pull request filter');
  const [owner, name] = repo.split('/');
  const variables: Record<string, string> = {owner, name};
  if (after) variables.after = after;
  const open = filter.state === 'open';
  let list: List, other: Count, allOpen: number;
  if (filter.category === 'all') {
    // Repository connections allow paging beyond the search API's 1,000-result limit.
    const closedStates = '[CLOSED, MERGED]';
    const data = await graphql<{repository: {list: List; other: Count}}>(`query RepositoryPullRequests($owner: String!, $name: String!, $after: String) {
      repository(owner: $owner, name: $name) {
        list: pullRequests(first: 30, after: $after, states: ${open ? '[OPEN]' : closedStates}, orderBy: {field: CREATED_AT, direction: DESC}) {
          totalCount ${rows}
        }
        other: pullRequests(first: 1, states: ${open ? closedStates : '[OPEN]'}) { totalCount }
      }
    }`, variables);
    ({list, other} = data.repository);
    allOpen = count(open ? list : other);
  } else {
    const prefix = 'repo:' + repo + ' ';
    variables.current = prefix + pullSearch(filter) + ' sort:created-desc';
    variables.other = prefix + pullSearch({...filter, state: open ? 'closed' : 'open'});
    const data = await graphql<{repository: {allOpen: Count}; list: List; other: Count}>(`query FilteredPullRequests(
      $owner: String!, $name: String!, $current: String!, $other: String!, $after: String
    ) {
      repository(owner: $owner, name: $name) { ${openCount} }
      list: search(query: $current, type: ISSUE, first: 30, after: $after) {
        totalCount: issueCount ${rows}
      }
      other: search(query: $other, type: ISSUE, first: 1) { totalCount: issueCount }
    }`, variables);
    ({list, other} = data);
    allOpen = count(data.repository.allOpen);
  }
  return {
    allOpen, open: count(open ? list : other), closed: count(open ? other : list),
    next: list.pageInfo.hasNextPage ? list.pageInfo.endCursor : null,
    items: list.nodes.map(item)
  };
}

interface CommitNode {
  oid: string;
  parents: {nodes: {oid: string}[]};
  committedDate: string;
  messageHeadline: string;
  author: {name: string | null; user: PullNode['author']} | null;
}

interface PullDetailNode extends PullNode {
  baseRefName: string;
  baseRefOid: string;
  headRefName: string;
  headRefOid: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  commits: Count & {nodes: {commit: CommitNode}[]; pageInfo: List['pageInfo']};
}

function commitItem({commit}: {commit: CommitNode}) {
  const firstParent = commit.parents?.nodes[0]?.oid;
  if (!/^[a-f0-9]{40}$/i.test(commit.oid) || !Number.isFinite(Date.parse(commit.committedDate)) ||
      (firstParent !== undefined && !/^[a-f0-9]{40}$/i.test(firstParent)) ||
      typeof commit.messageHeadline !== 'string') throw new Error('Invalid pull request commit');
  const user = commit.author?.user;
  return {
    sha: commit.oid, firstParent, date: commit.committedDate, message: commit.messageHeadline,
    author: user?.login || commit.author?.name || 'Unknown',
    avatar: user?.avatarUrl?.startsWith('https://avatars.githubusercontent.com/') ? user.avatarUrl : undefined
  };
}

// Checks may require additional GitHub App permissions. A denied query must not hide the timeline.
async function checkRuns(graphql: GraphQL, owner: string, name: string, number: number) {
  type Rollup = {contexts: {checkRunCount: number}};
  const data = await graphql<{repository: {pullRequest: {statusCheckRollup: Rollup | null}}}>(`
    query PullChecks($owner: String!, $name: String!, $number: Int!) {
      repository(owner: $owner, name: $name) {
        pullRequest(number: $number) { statusCheckRollup { contexts(first: 1) { checkRunCount } } }
      }
    }`, {owner, name, number});
  const rollup = data.repository.pullRequest.statusCheckRollup;
  return rollup === null ? 0 : rollup.contexts.checkRunCount;
}

export async function getPullCommits(graphql: GraphQL, repo: string, number: number, after?: string): Promise<PullCommitPage> {
  if (!Number.isSafeInteger(number) || number <= 0 || number > 2147483647 ||
      (after !== undefined && typeof after !== 'string')) throw new Error('Invalid pull request query');
  const [owner, name] = repo.split('/');
  const variables = {owner, name, number, ...(after ? {after} : {})};
  const checks = after ? undefined : checkRuns(graphql, owner, name, number).catch(() => undefined);
  const {repository} = await graphql<{repository: {pullRequest: PullDetailNode; allOpen: Count}}>(`
    query PullCommits($owner: String!, $name: String!, $number: Int!, $after: String) {
      repository(owner: $owner, name: $name) {
        ${openCount}
        pullRequest(number: $number) {
          ${pullFields}
          baseRefName baseRefOid headRefName headRefOid additions deletions changedFiles
          commits(first: 50, after: $after) {
            totalCount pageInfo { hasNextPage endCursor }
            nodes { commit {
              oid committedDate messageHeadline parents(first: 1) { nodes { oid } }
              author { name user { login avatarUrl(size: 40) } }
            } }
          }
        }
      }
    }`, variables);
  const pr = repository.pullRequest;
  if (pr.number !== number || ![pr.baseRefOid, pr.headRefOid].every(sha => /^[a-f0-9]{40}$/i.test(sha))) {
    throw new Error('Invalid pull request revision');
  }
  const {pageInfo, nodes} = pr.commits;
  return {
    detail: {
      ...item(pr), base: pr.baseRefName, baseSha: pr.baseRefOid, head: pr.headRefName, headSha: pr.headRefOid,
      additions: pr.additions, deletions: pr.deletions, changedFiles: pr.changedFiles,
      conversation: pr.totalCommentsCount ?? undefined, checks: await checks,
      commitCount: count(pr.commits), allOpen: count(repository.allOpen)
    },
    commits: nodes.map(commitItem),
    next: pageInfo.hasNextPage ? pageInfo.endCursor : null
  };
}
