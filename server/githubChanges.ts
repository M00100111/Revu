import type {ChangedFile, ChangeFiles, FileComparison, PendingReview, PullFiles, ReviewInput, ReviewThread} from '../shared/githubChanges';
import {checkSha, RequestError} from './githubApi';
import type {GraphQL} from './githubPullRequests';

type Rest = (path: string) => Promise<Response>;
type Pull<T> = {repository: {pullRequest: T}};
type Connection<T> = {nodes: T[]; pageInfo: {hasNextPage: boolean; endCursor: string | null}};

function variables(repo: string, number: number) {
  if (!Number.isSafeInteger(number) || number <= 0 || number > 2147483647) throw new Error('Invalid pull request.');
  const [owner, name] = repo.split('/');
  return {owner, name, number};
}

function next(page: Connection<unknown>, after?: string) {
  if (!page.pageInfo.hasNextPage) return;
  const cursor = page.pageInfo.endCursor;
  if (!cursor || cursor === after) throw new Error('Invalid page cursor.');
  return cursor;
}

function status(value: string): ChangedFile['status'] {
  switch (value.toUpperCase()) {
    case 'ADDED': return 'ADDED';
    case 'REMOVED':
    case 'DELETED': return 'DELETED';
    case 'COPIED': return 'COPIED';
    case 'RENAMED': return 'RENAMED';
    case 'CHANGED': return 'CHANGED';
    case 'UNCHANGED': return 'UNCHANGED';
    default: return 'MODIFIED';
  }
}

interface RestFile {filename: string; status: string; previous_filename?: string}

function restFile(file: RestFile): ChangedFile {
  if (typeof file.filename !== 'string' || !file.filename) throw new Error('Invalid file.');
  const result: ChangedFile = {path: file.filename, status: status(file.status)};
  if (typeof file.previous_filename === 'string') result.previousPath = file.previous_filename;
  return result;
}

async function restFiles(request: Rest, path: string, remaining?: Set<string>): Promise<ChangeFiles> {
  const files: ChangedFile[] = [];
  for (let page = 1; page <= 30; page++) {
    const response = await request(path + '?per_page=100&page=' + page);
    const data = await response.json();
    const rows: RestFile[] = Array.isArray(data) ? data : data.files;
    for (const row of rows) {
      if (!remaining || remaining.delete(row.filename)) files.push(restFile(row));
    }
    if (remaining?.size === 0 || !response.headers.get('link')?.includes('rel="next"')) break;
  }
  return {files, truncated: files.length >= 3000};
}

export async function getChangedFiles(request: Rest, range: FileComparison): Promise<ChangeFiles> {
  if (range.kind === 'commit') return restFiles(request, '/commits/' + checkSha(range.sha));
  if (range.kind !== 'compare') throw new Error('Invalid comparison.');
  // Compare paginates commits, but only page one contains files (at most 300).
  const path = '/compare/' + checkSha(range.base) + '...' + checkSha(range.head) + '?per_page=1';
  const data = await (await request(path)).json();
  const files: ChangedFile[] = data.files.map(restFile);
  return {files, truncated: files.length >= 300};
}

async function lastReview(graphql: GraphQL, repo: string, number: number, login: string) {
  type Reviews = {reviews: {nodes: {commit: {oid: string} | null}[]}};
  const {repository} = await graphql<Pull<Reviews>>(`query LastReview(
    $owner: String!, $name: String!, $number: Int!, $login: String!
  ) {
    repository(owner: $owner, name: $name) {
      pullRequest(number: $number) {
        reviews(author: $login, last: 1, states: [COMMENTED, APPROVED, CHANGES_REQUESTED, DISMISSED]) {
          nodes { commit { oid } }
        }
      }
    }
  }`, {...variables(repo, number), login});
  const reviews = repository.pullRequest.reviews.nodes;
  if (!reviews.length) return null;
  return reviews[0].commit ? checkSha(reviews[0].commit.oid) : undefined;
}

interface FilePage {
  id: string;
  headRefOid: string;
  changedFiles: number;
  files: Connection<{path: string; changeType: string; viewerViewedState: string}>;
}

async function listPullFiles(graphql: GraphQL, request: Rest, repo: string, number: number): Promise<PullFiles> {
  const args = variables(repo, number);
  const files: ChangedFile[] = [];
  let headSha = '', pullId = '', expected = 0;
  let after: string | undefined;
  do {
    const {repository} = await graphql<Pull<FilePage>>(`query PullFiles(
      $owner: String!, $name: String!, $number: Int!, $after: String
    ) {
      repository(owner: $owner, name: $name) {
        pullRequest(number: $number) {
          id headRefOid changedFiles
          files(first: 100, after: $after) {
            nodes { path changeType viewerViewedState }
            pageInfo { hasNextPage endCursor }
          }
        }
      }
    }`, {...args, ...(after ? {after} : {})});
    const pull = repository.pullRequest;
    if (!pull.id || (after && (pull.id !== pullId || pull.headRefOid !== headSha))) {
      throw new RequestError('offline', 'The pull request changed. Refresh and try again.');
    }
    pullId = pull.id;
    headSha = checkSha(pull.headRefOid);
    expected = pull.changedFiles;
    for (const {path, changeType, viewerViewedState} of pull.files.nodes) {
      if (typeof path !== 'string' || !path) throw new Error('Invalid file.');
      const viewed = viewerViewedState === 'VIEWED' || viewerViewedState === 'UNVIEWED' || viewerViewedState === 'DISMISSED'
        ? viewerViewedState : undefined;
      files.push({path, status: status(changeType), viewed});
    }
    after = next(pull.files, after);
  } while (after);

  // GraphQL does not provide the old path. Its absence must not hide the file tree.
  const renamed = files.filter(file => file.status === 'RENAMED' || file.status === 'COPIED');
  if (renamed.length) {
    const paths = new Set(renamed.map(file => file.path));
    const history = await restFiles(request, '/pulls/' + number + '/files', paths).catch(() => undefined);
    const old = new Map(history?.files.map(file => [file.path, file.previousPath]));
    for (const file of renamed) {
      const previous = old.get(file.path);
      if (previous) file.previousPath = previous;
    }
  }
  return {pullId, headSha, files, truncated: files.length < expected};
}

export async function getPullFiles(graphql: GraphQL, request: Rest, repo: string, number: number, login?: string): Promise<PullFiles> {
  const review = login ? lastReview(graphql, repo, number, login).catch(() => undefined) : undefined;
  const page = await listPullFiles(graphql, request, repo, number).catch(async error => {
    // Some installations allow REST file reads but not viewer-specific GraphQL data.
    if (!(error instanceof RequestError) || error.code !== 'inaccessible') throw error;
    const path = '/pulls/' + number;
    const pull = await (await request(path)).json();
    if (typeof pull.node_id !== 'string' || !pull.node_id) throw new Error('Invalid pull request.');
    const {files} = await restFiles(request, path + '/files');
    return {pullId: pull.node_id, headSha: checkSha(pull.head.sha), files, truncated: files.length < pull.changed_files};
  });
  return {...page, lastReviewSha: await review};
}

interface Thread {
  id: string;
  path: string;
  isResolved: boolean;
  isOutdated: boolean;
  comments: {nodes: {
    author: {login: string; avatarUrl: string} | null;
    bodyText: string;
    createdAt: string;
    url: string;
    originalCommit: {oid: string} | null;
  }[]};
}

export async function getPullThreads(graphql: GraphQL, repo: string, number: number): Promise<ReviewThread[]> {
  const args = variables(repo, number);
  const threads: ReviewThread[] = [];
  let after: string | undefined;
  do {
    const {repository} = await graphql<Pull<{reviewThreads: Connection<Thread>}>>(`query PullThreads(
      $owner: String!, $name: String!, $number: Int!, $after: String
    ) {
      repository(owner: $owner, name: $name) {
        pullRequest(number: $number) {
          reviewThreads(first: 100, after: $after) {
            nodes {
              id path isResolved isOutdated
              comments(first: 1) { nodes {
                author { login avatarUrl(size: 40) } createdAt bodyText url originalCommit { oid }
              } }
            }
            pageInfo { hasNextPage endCursor }
          }
        }
      }
    }`, {...args, ...(after ? {after} : {})});
    const page = repository.pullRequest.reviewThreads;
    for (const thread of page.nodes) {
      const first = thread.comments.nodes[0];
      if (!first) continue;
      const avatar = first.author?.avatarUrl;
      threads.push({
        id: thread.id, path: thread.path, resolved: thread.isResolved, outdated: thread.isOutdated,
        originalSha: first.originalCommit?.oid, author: first.author?.login || 'ghost',
        avatar: avatar?.startsWith('https://avatars.githubusercontent.com/') ? avatar : undefined,
        date: first.createdAt, body: first.bodyText,
        url: first.url?.startsWith('https://github.com/') ? first.url : 'https://github.com/' + repo + '/pull/' + number + '/files'
      });
    }
    after = next(page, after);
  } while (after);
  return threads;
}

type DraftComment = {path: string; line: number | null; originalLine: number | null; body: string};
interface Draft {
  id: string;
  body: string;
  comments: Connection<DraftComment> & {totalCount: number};
}

export async function getPendingReview(graphql: GraphQL, repo: string, number: number, login?: string): Promise<PendingReview | null> {
  if (!login) throw new Error('Missing GitHub account.');
  const args = {...variables(repo, number), login};
  let after: string | undefined;
  let draft: PendingReview | undefined;
  do {
    const {repository} = await graphql<Pull<{reviews: {nodes: Draft[]}}>>(`query PendingReview(
      $owner: String!, $name: String!, $number: Int!, $login: String!, $after: String
    ) {
      repository(owner: $owner, name: $name) {
        pullRequest(number: $number) {
          reviews(author: $login, states: [PENDING], first: 1) {
            nodes {
              id body
              comments(first: 100, after: $after) {
                totalCount nodes { path line originalLine body }
                pageInfo { hasNextPage endCursor }
              }
            }
          }
        }
      }
    }`, {...args, ...(after ? {after} : {})});
    const review = repository.pullRequest.reviews.nodes[0];
    if (!review) return null;
    draft ??= {id: review.id, body: review.body, comments: []};
    if (!review.id || review.id !== draft.id) throw new Error('Pending review changed.');
    for (const {path, line, originalLine, body} of review.comments.nodes) {
      draft.comments.push({path, line: line ?? originalLine ?? undefined, body});
    }
    after = next(review.comments, after);
    if (!after && draft.comments.length !== review.comments.totalCount) throw new Error('Pending review changed.');
  } while (after);
  return draft;
}

export async function setFileViewed(graphql: GraphQL, pullId: string, path: string, viewed: boolean) {
  if (!pullId || typeof pullId !== 'string' || typeof path !== 'string' || !path || typeof viewed !== 'boolean') {
    throw new Error('Invalid file.');
  }
  const mutation = viewed ? 'markFileAsViewed' : 'unmarkFileAsViewed';
  const result = await graphql<{file: {pullRequest: {id: string}}}>(`mutation SetFileViewed($pullId: ID!, $path: String!) {
    file: ${mutation}(input: {pullRequestId: $pullId, path: $path}) { pullRequest { id } }
  }`, {pullId, path});
  if (result.file?.pullRequest?.id !== pullId) throw new Error('Could not update file.');
  return true;
}

interface ReviewTarget {
  id: string;
  headRefOid: string;
  viewerDidAuthor: boolean;
  reviews: {nodes: {id: string; comments: {totalCount: number}}[]};
}

type SubmittedReview = {result: {pullRequestReview: {id: string; state: string}}};

export async function submitReview(graphql: GraphQL, repo: string, number: number, login: string | undefined, input: ReviewInput) {
  if (!login || typeof input?.body !== 'string' || !['COMMENT', 'APPROVE', 'REQUEST_CHANGES'].includes(input.event)) {
    throw new Error('Invalid review.');
  }
  checkSha(input.headSha);
  // Confirm the exact pending review before publishing any comments authored on github.com.
  const {repository} = await graphql<Pull<ReviewTarget>>(`query ReviewTarget(
    $owner: String!, $name: String!, $number: Int!, $login: String!
  ) {
    repository(owner: $owner, name: $name) {
      pullRequest(number: $number) {
        id headRefOid viewerDidAuthor
        reviews(author: $login, states: [PENDING], first: 1) {
          nodes { id comments(first: 1) { totalCount } }
        }
      }
    }
  }`, {...variables(repo, number), login});
  const pull = repository.pullRequest;
  const pending = pull.reviews.nodes[0];
  if (!pull.id || pull.headRefOid !== input.headSha || pending?.id !== input.pendingId ||
      (pending && pending.comments.totalCount !== input.pendingCount)) {
    throw new RequestError('offline', 'The pull request or pending review changed. Refresh and try again.');
  }
  if (pull.viewerDidAuthor && input.event !== 'COMMENT') {
    throw new RequestError('inaccessible', 'You can only comment on your own pull request.', 'selfReview');
  }

  const {event, body} = input;
  const {result} = pending
    ? await graphql<SubmittedReview>(`mutation SubmitReview($id: ID!, $event: PullRequestReviewEvent!, $body: String!) {
        result: submitPullRequestReview(input: {pullRequestReviewId: $id, event: $event, body: $body}) {
          pullRequestReview { id state }
        }
      }`, {id: pending.id, event, body})
    : await graphql<SubmittedReview>(`mutation AddReview($id: ID!, $sha: GitObjectID!, $event: PullRequestReviewEvent!, $body: String!) {
        result: addPullRequestReview(input: {pullRequestId: $id, commitOID: $sha, event: $event, body: $body}) {
          pullRequestReview { id state }
        }
      }`, {id: pull.id, sha: input.headSha, event, body});
  if (!result?.pullRequestReview?.id || result.pullRequestReview.state === 'PENDING') {
    throw new RequestError('offline', 'Could not confirm review submission. Refresh before trying again.');
  }
  return true;
}
