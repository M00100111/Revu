import type {GitHubCodeError} from './github';

export type ViewedState = 'VIEWED' | 'UNVIEWED' | 'DISMISSED';
export interface ChangedFile {
  path: string;
  previousPath?: string;
  status: 'ADDED' | 'MODIFIED' | 'DELETED' | 'RENAMED' | 'COPIED' | 'CHANGED' | 'UNCHANGED';
  viewed?: ViewedState;
}
export interface ChangeFiles {
  files: ChangedFile[];
  truncated: boolean;
}
export interface PullFiles extends ChangeFiles {
  pullId: string;
  headSha: string;
  // null means never reviewed, undefined means unavailable.
  lastReviewSha?: string | null;
}
export type FileComparison = {kind: 'commit'; sha: string} | {kind: 'compare'; base: string; head: string};

export type DiffSide = 'LEFT' | 'RIGHT';
export interface CommentTarget {
  path: string;
  line?: number;
  side?: DiffSide;
  startLine?: number;
  startSide?: DiffSide;
}
export interface ReviewComment {
  id: string;
  author: string;
  avatar?: string;
  association?: string;
  date: string;
  body: string;
  pending: boolean;
  canEdit: boolean;
  canDelete: boolean;
}
export type CommentMode = 'single' | 'start' | 'pending';
export type CommentAction =
  | {kind: 'new'; target: CommentTarget; body: string; mode: CommentMode; commitSha?: string}
  | {kind: 'reply'; threadId: string; body: string; mode: CommentMode}
  | {kind: 'edit'; commentId: string; body: string}
  | {kind: 'delete'; commentId: string}
  | {kind: 'resolve'; threadId: string; resolved: boolean};
export type CommentInput = CommentAction & {headSha: string; pendingId?: string};
export interface PullDiffRequest {
  path: string;
  headSha: string;
  baseSha: string;
  range?: FileComparison;
}
export interface PullDiffFile {
  text: string;
  deleted: boolean;
  patch?: string;
  additions?: number;
  deletions?: number;
  status: ChangedFile['status'];
  reason?: string;
  previousPath?: string;
}

export interface ReviewThread {
  side?: DiffSide;
  line?: number;
  startLine?: number;
  startSide?: DiffSide;
  originalLine?: number;
  originalStartLine?: number;
  fileLevel?: boolean;
  canResolve?: boolean;
  canUnresolve?: boolean;
  canReply?: boolean;
  comments?: ReviewComment[];
  id: string;
  path: string;
  resolved: boolean;
  outdated: boolean;
  originalSha?: string;
  author: string;
  avatar?: string;
  date: string;
  body: string;
  url: string;
}
export interface PendingReview {
  id: string;
  commitSha?: string;
  body: string;
  comments: {path: string; line?: number; body: string}[];
}
export type ReviewEvent = 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES';
export interface ReviewInput {
  event: ReviewEvent;
  body: string;
  headSha: string;
  pendingId?: string;
  pendingCount?: number;
}
// These denials cannot be fixed by changing the app's installation.
export type AccessRestriction = 'notFound' | 'selfReview';
export type ChangeResult<T> = {data: T} | {error: GitHubCodeError; message?: string; reason?: AccessRestriction};

export interface GitHubChangesApi {
  pullDiff(repo: string, number: number, input: PullDiffRequest): Promise<ChangeResult<PullDiffFile>>;
  comment(repo: string, number: number, input: CommentInput): Promise<ChangeResult<boolean>>;
  pullFiles(repo: string, number: number): Promise<ChangeResult<PullFiles>>;
  changedFiles(repo: string, range: FileComparison): Promise<ChangeResult<ChangeFiles>>;
  pullThreads(repo: string, number: number): Promise<ChangeResult<ReviewThread[]>>;
  pendingReview(repo: string, number: number): Promise<ChangeResult<PendingReview | null>>;
  setFileViewed(repo: string, pullId: string, path: string, viewed: boolean): Promise<ChangeResult<boolean>>;
  submitReview(repo: string, number: number, input: ReviewInput): Promise<ChangeResult<boolean>>;
}
