/** What a plugin action may hand back besides data: a file, or a link for someone else. */
export interface ActionDownload { fileName: string; mediaType: string; base64: string }
export interface OfferedFile { url: string; fileName: string; viewable: boolean }
export interface SharedLink { url: string; label: string }

// Types a browser shows without running anything. Anything else (HTML, SVG, scripts) is only
// saved: opened from a blob URL it would run with this app's rights.
const VIEWABLE = new Set(['application/pdf', 'image/png', 'image/jpeg', 'text/plain', 'text/csv']);

/** Saves a file an action handed back and keeps a link to open it, e.g. to print a PDF. */
export function offerDownload(download: ActionDownload): OfferedFile {
  const bytes = Uint8Array.from(atob(download.base64), (char) => char.charCodeAt(0));
  const viewable = VIEWABLE.has(download.mediaType);
  const url = URL.createObjectURL(new Blob([bytes], { type: viewable ? download.mediaType : 'application/octet-stream' }));
  const link = document.createElement('a');
  // eslint-disable-next-line no-control-regex
  link.href = url; link.download = (download.fileName || 'download').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').slice(0, 120);
  document.body.appendChild(link); link.click(); link.remove();
  return { url, fileName: link.download, viewable };
}

/** A path is completed with the address this app runs at; anything but a web address is dropped. */
export function shareLink(share: unknown): SharedLink | undefined {
  const { url, label } = (share || {}) as { url?: unknown; label?: unknown };
  if (typeof url !== 'string') return undefined;
  try {
    const full = new URL(url, window.location.origin);
    return /^https?:$/.test(full.protocol) ? { url: full.toString(), label: typeof label === 'string' && label ? label : 'Link' } : undefined;
  } catch { return undefined; }
}
