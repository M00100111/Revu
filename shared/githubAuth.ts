export type GitHubAuthState =
  | {status: 'signedOut'; message?: string}
  | {status: 'connecting' | 'checking'}
  | {status: 'waiting'; code: string; message?: string}
  | {status: 'connected'; login: string; name: string | null; avatarUrl: string}
  | {status: 'unavailable'; message: string};

export type GitHubAuthAction = 'status' | 'connect' | 'cancel' | 'openBrowser' | 'copyCode' | 'retry' | 'signOut';

export interface GitHubAuthApi {
  run(action: GitHubAuthAction): Promise<GitHubAuthState>;
  onChange(listener: (state: GitHubAuthState) => void): () => void;
}
