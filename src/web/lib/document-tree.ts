// The Documents tab: paths of the active generation grouped by folder, with passage counts and the
// in-graph flag when the server sends them (`documents`); older servers send only `paths`.

export interface DocumentInfo {
  path: string;
  passages: number | null;
  inGraph: boolean | null;
}

export interface DocumentsResponse {
  source: string;
  generation: number | null;
  paths: string[];
  documents?: { path: string; passages: number; inGraph: boolean }[];
}

export function documentList(r: DocumentsResponse): DocumentInfo[] {
  if (Array.isArray(r.documents)) return r.documents.map((d) => ({ path: d.path, passages: d.passages, inGraph: d.inGraph }));
  return r.paths.map((path) => ({ path, passages: null, inGraph: null }));
}

export interface Folder {
  name: string;
  files: (DocumentInfo & { name: string })[];
}

// One level of folders: the path up to the last "/" (a trailing "/" belongs to the name), or "(top level)".
export function foldersOf(docs: DocumentInfo[], filter = ""): Folder[] {
  const q = filter.trim().toLowerCase();
  const byFolder = new Map<string, Folder>();
  for (const d of docs) {
    if (q && !d.path.toLowerCase().includes(q)) continue;
    const cut = d.path.lastIndexOf("/", d.path.length - 2);
    const folder = cut > 0 ? d.path.slice(0, cut) : "(top level)";
    const name = cut > 0 ? d.path.slice(cut + 1) : d.path;
    let f = byFolder.get(folder);
    if (!f) byFolder.set(folder, (f = { name: folder, files: [] }));
    f.files.push({ ...d, name });
  }
  return [...byFolder.values()].sort((a, b) => (a.name === "(top level)" ? -1 : b.name === "(top level)" ? 1 : a.name.localeCompare(b.name)));
}
