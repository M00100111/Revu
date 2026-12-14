import type {ChangedFile, PendingReview, PullFiles, ReviewInput} from '../shared/githubChanges';
import {changeStatus, type GitHubDiffs} from './githubDiff';
import {checkSha, RequestError} from './githubApi';
import type {GraphQL} from './githubPullRequests';

type Rest = (path: string) => Promise<Response>;
export type Pull<T> = {repository: {pullRequest: T}};
export type Connection<T> = {nodes: T[]; pageInfo: {hasNextPage: boolean; endCursor: string | null}};

export function variables(repo: string, number: number) {
  if (!Number.isSafeInteger(number) || number <= 0 || number > 2147483647) throw new Error('Invalid pull request.');
  const [owner, name] = repo.split('/');
  return {owner, name, number};
}

export function next(page: Connection<unknown>, after?: string) {
  if (!page.pageInfo.hasNextPage) return;
  const cursor = page.pageInfo.endCursor;
  if (!cursor || cursor === after) throw new Error('Invalid page cursor.');
  return cursor;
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
  baseRefOid: string;
  changedFiles: number;
  files: Connection<{path: string; changeType: string; viewerViewedState: string}>;
}

async function listPullFiles(graphql: GraphQL, diffs: GitHubDiffs, repo: string, number: number): Promise<PullFiles> {
  const args = variables(repo, number);
  const files: ChangedFile[] = [];
  let headSha = '', baseSha = '', pullId = '', expected = 0;
  let after: string | undefined;
  do {
    const {repository} = await graphql<Pull<FilePage>>(`query PullFiles(
      $owner: String!, $name: String!, $number: Int!, $after: String
    ) {
      repository(owner: $owner, name: $name) {
        pullRequest(number: $number) {
          id headRefOid baseRefOid changedFiles
          files(first: 100, after: $after) {
            nodes { path changeType viewerViewedState }
            pageInfo { hasNextPage endCursor }
          }
        }
      }
    }`, {...args, ...(after ? {after} : {})});
    const pull = repository.pullRequest;
    if (!pull.id || (after && (pull.id !== pullId || pull.headRefOid !== headSha || pull.baseRefOid !== baseSha))) {
      throw new RequestError('offline', 'The pull request changed. Refresh and try again.');
    }
    pullId = pull.id;
    headSha = checkSha(pull.headRefOid);
    baseSha = checkSha(pull.baseRefOid);
    expected = pull.changedFiles;
    for (const {path, changeType, viewerViewedState} of pull.files.nodes) {
      if (typeof path !== 'string' || !path) throw new Error('Invalid file.');
      const viewed = viewerViewedState === 'VIEWED' || viewerViewedState === 'UNVIEWED' || viewerViewedState === 'DISMISSED'
        ? viewerViewedState : undefined;
      files.push({path, status: changeStatus(changeType), viewed});
    }
    after = next(pull.files, after);
  } while (after);

  // GraphQL does not provide the old path. Its absence must not hide the file tree.
  const renamed = files.filter(file => file.status === 'RENAMED' || file.status === 'COPIED');
  if (renamed.length) {
    const paths = new Set(renamed.map(file => file.path));
    const history = await diffs.list(repo, {kind: 'pull', number, head: headSha, base: baseSha}, paths).catch(() => undefined);
    const old = new Map(history?.files.map(file => [file.path, file.previousPath]));
    for (const file of renamed) {
      const previous = old.get(file.path);
      if (previous) file.previousPath = previous;
    }
  }
  return {pullId, headSha, files, truncated: files.length < expected};
}

export async function getPullFiles(graphql: GraphQL, request: Rest, diffs: GitHubDiffs, repo: string, number: number, login?: string): Promise<PullFiles> {
  const review = login ? lastReview(graphql, repo, number, login).catch(() => undefined) : undefined;
  const page = await listPullFiles(graphql, diffs, repo, number).catch(async error => {
    // Some installations allow REST file reads but not viewer-specific GraphQL data.
    if (!(error instanceof RequestError) || error.code !== 'inaccessible') throw error;
    const path = '/pulls/' + number;
    const pull = await (await request(path)).json();
    if (typeof pull.node_id !== 'string' || !pull.node_id) throw new Error('Invalid pull request.');
    const {files} = await diffs.list(repo, {kind: 'pull', number, head: pull.head.sha, base: pull.base.sha});
    return {pullId: pull.node_id, headSha: checkSha(pull.head.sha), files, truncated: files.length < pull.changed_files};
  });
  return {...page, lastReviewSha: await review};
}

type DraftComment = {path: string; line: number | null; originalLine: number | null; body: string};
interface Draft {
  id: string;
  commit: {oid: string} | null;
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
              id body commit { oid }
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
    if (review.commit) draft.commitSha = checkSha(review.commit.oid);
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
