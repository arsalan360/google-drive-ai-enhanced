export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, exp);
  return `${val >= 100 || exp === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[exp]}`;
}

export function formatRelativeDate(dateInput: string | Date): string {
  const date = typeof dateInput === 'string' ? new Date(dateInput) : dateInput;
  const diffMs = Date.now() - date.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d ago`;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function formatShortSha(sha: string): string {
  if (!sha || sha.length < 12) return sha;
  return `${sha.slice(0, 8)}...${sha.slice(-4)}`;
}

export function fileTypeLabel(mimeType: string, name: string, isEncrypted: boolean): string {
  if (isEncrypted) return 'Encrypted';
  if (mimeType.startsWith('image/')) return 'Image';
  if (mimeType === 'application/pdf') return 'PDF';
  if (mimeType === 'text/markdown' || /\.md$/i.test(name)) return 'Markdown';
  if (mimeType === 'application/json' || /\.json$/i.test(name)) return 'JSON';
  if (mimeType.startsWith('text/')) return 'Text';
  if (mimeType.includes('zip') || mimeType.includes('tar')) return 'Archive';
  const ext = name.split('.').pop();
  return ext && ext.length <= 5 ? ext.toUpperCase() : 'Binary';
}
