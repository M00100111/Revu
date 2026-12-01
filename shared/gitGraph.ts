import type {GitCommit} from './gitStatus';

export interface GitGraphQuery {
  scope: 'current' | 'all';
  remotes: boolean;
  skip?: number;
  count?: number;
}

export interface GitGraphBranch {
  name: string;
  kind: 'detached' | 'current' | 'upstream' | 'local-main' | 'remote-main' | 'origin' | 'ordinary';
}

export interface GitGraphCommit extends GitCommit {
  parents: string[];
  branches: GitGraphBranch[];
}

export interface GitGraphPage {
  items: GitGraphCommit[];
  head: string | null;
  version: string;
  more: boolean;
}

interface Track {sha: string; color: number}
export interface GraphLine {from: number; to: number; color: number}
export interface GraphRow {
  lane: number;
  color: number;
  incoming: boolean;
  through: GraphLine[];
  outgoing: GraphLine[];
  width: number;
}

// Each occupied column is a path to a parent expected later in topological order.
// Keeping columns in place also keeps the graph continuous between loaded pages.
export function graphRows(commits: Pick<GitGraphCommit, 'sha' | 'parents'>[]): GraphRow[] {
  const tracks: (Track | null)[] = [];
  let nextColor = 0;
  function vacant() {
    const hole = tracks.indexOf(null);
    return hole === -1 ? tracks.length : hole;
  }
  return commits.map(({sha, parents}) => {
    const expected = tracks.findIndex(track => track?.sha === sha);
    const lane = expected < 0 ? vacant() : expected;
    const color = tracks[lane]?.color ?? nextColor++;
    const through: GraphLine[] = [];
    tracks.forEach((track, index) => {
      if (track && index !== lane) through.push({from:index, to:index, color:track.color});
    });
    const previousWidth = tracks.length;
    tracks[lane] = null;
    const outgoing = parents.map((parent, i) => {
      let to = tracks.findIndex(track => track?.sha === parent);
      if (to === -1) {
        to = i === 0 ? lane : vacant();
        tracks[to] = {sha:parent, color:i === 0 ? color : nextColor++};
      }
      return {from:lane, to, color:tracks[to]!.color};
    });
    while (tracks.length && !tracks[tracks.length - 1]) tracks.pop();
    return {lane, color, incoming:expected >= 0, through, outgoing,
      width:Math.max(lane + 1, previousWidth, tracks.length)};
  });
}
