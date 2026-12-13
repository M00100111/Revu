import type {ChangedFile} from '../shared/githubChanges';

interface Directory {
  folders: Map<string, Directory>;
  files: ChangedFile[];
}

interface Row {
  path: string;
  name: string;
  depth: number;
  file?: ChangedFile;
}

const order = new Intl.Collator('en', {numeric: true, sensitivity: 'base'});

function directory(): Directory {
  return {folders: new Map(), files: []};
}

export function changeRows(files: ChangedFile[], filter: string, collapsed: ReadonlySet<string>): Row[] {
  const query = filter.trim().toLowerCase();
  const root = directory();
  for (const file of files) {
    if (query && !file.path.toLowerCase().includes(query)) continue;
    let parent = root;
    for (const name of file.path.split('/').slice(0, -1)) {
      let child = parent.folders.get(name);
      if (!child) {
        child = directory();
        parent.folders.set(name, child);
      }
      parent = child;
    }
    parent.files.push(file);
  }

  const rows: Row[] = [];
  function visit(parent: Directory, prefix: string, depth: number) {
    for (let [name, folder] of [...parent.folders].sort(([a], [b]) => order.compare(a, b))) {
      while (!folder.files.length && folder.folders.size === 1) {
        const [child, next] = folder.folders.entries().next().value!;
        name += '/' + child;
        folder = next;
      }
      const path = prefix + name;
      rows.push({name, path, depth});
      if (!collapsed.has(path)) visit(folder, path + '/', depth + 1);
    }
    for (const file of parent.files.sort((a, b) => order.compare(a.path, b.path))) {
      rows.push({name: file.path.slice(prefix.length), path: file.path, depth, file});
    }
  }
  visit(root, '', 0);
  return rows;
}

export function revealFolders(collapsed: ReadonlySet<string>, path: string) {
  return new Set([...collapsed].filter(folder => !path.startsWith(folder + '/')));
}
