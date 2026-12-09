/** Files and folders dropped on the window, keeping relative paths. */

interface ReadableFile extends FileSystemFileEntry {
  file(success: (file: File) => void, error?: (err: DOMException) => void): void;
}

function readEntries(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  return new Promise((resolve, reject) => {
    const all: FileSystemEntry[] = [];
    const next = () => {
      reader.readEntries((batch) => {
        if (batch.length === 0) {
          resolve(all);
          return;
        }
        all.push(...batch);
        next();
      }, reject);
    };
    next();
  });
}

function readFile(entry: ReadableFile): Promise<File> {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

async function walk(entry: FileSystemEntry, prefix: string, out: File[]): Promise<void> {
  if (entry.isFile) {
    const file = await readFile(entry as ReadableFile);
    const relative = `${prefix}${entry.name}`;
    out.push(new File([file], relative, { type: file.type, lastModified: file.lastModified }));
    return;
  }
  if (!entry.isDirectory) return;
  const children = await readEntries((entry as FileSystemDirectoryEntry).createReader());
  for (const child of children) await walk(child, `${prefix}${entry.name}/`, out);
}

/**
 * Read a drop. Directory entries keep their path in the File name
 * (`src/main.ts`), which is what the importer stores.
 */
export async function filesFromDrop(transfer: DataTransfer): Promise<File[]> {
  const entries: FileSystemEntry[] = [];
  for (const item of transfer.items) {
    const entry = item.webkitGetAsEntry?.();
    if (entry) entries.push(entry);
  }
  if (entries.length === 0) return [...transfer.files];
  const out: File[] = [];
  for (const entry of entries) await walk(entry, "", out);
  return out.length > 0 ? out : [...transfer.files];
}
