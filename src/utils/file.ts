export function formatSize(bytes: number) {
  if (!bytes) return '0 o';
  const units = ['o', 'Ko', 'Mo', 'Go', 'To'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  const value = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: i ? 1 : 0 }).format(bytes / Math.pow(1024, i));
  return value + '\u00a0' + units[i];
}

// Fichiers d'une entrée glissée (fichier ou dossier, récursif). Les fichiers d'un dossier
// reçoivent son chemin dans webkitRelativePath, comme avec le sélecteur de dossier.
export async function filesFromEntry(entry: FileSystemEntry): Promise<File[]> {
  if (entry.isFile) {
    const file = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej));
    const path = entry.fullPath.replace(/^\//, '');
    if (path !== file.name) Object.defineProperty(file, 'webkitRelativePath', { value: path });
    return [file];
  }
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  const out: File[] = [];
  // readEntries rend les entrées par lots (100 sous Chrome) : lire jusqu'à un lot vide
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
    if (!batch.length) return out;
    for (const child of batch) out.push(...await filesFromEntry(child));
  }
}

export function getFileIcon(type: string) {
  if (type.startsWith('image/')) return 'bi-file-image-fill';
  if (type.startsWith('video/')) return 'bi-film';
  if (type.startsWith('audio/')) return 'bi-music-note-beamed';
  if (type.includes('pdf')) return 'bi-file-pdf-fill';
  if (type.includes('zip') || type.includes('rar')) return 'bi-file-zip-fill';
  if (type.includes('sheet') || type.includes('csv')) return 'bi-file-spreadsheet-fill';
  if (type.includes('word')) return 'bi-file-word-fill';
  return 'bi-file-earmark-fill';
}
