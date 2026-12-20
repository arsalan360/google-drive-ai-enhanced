import type { ActionTaskCategory, ActionTaskPriority, ExtractionOrigin } from './api.ts';

export interface ExportableRadarTask {
  id: number;
  title: string;
  description: string;
  category: ActionTaskCategory;
  status: 'PENDING' | 'COMPLETED';
  priority: ActionTaskPriority;
  dueDate: string | null;
  dueDateLabel: string | null;
  dateConfidence: 'EXACT' | 'RELATIVE' | 'MISSING';
  origin: ExtractionOrigin;
  sourceFileName: string;
  sourcePageNumber: number | null;
  sourceQuote: string | null;
}

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function compactDate(isoDateOnly: string): string {
  return isoDateOnly.replace(/-/g, '');
}

function nextIsoDay(isoDateOnly: string): string {
  const [y, m, d] = isoDateOnly.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + 1));
  return dt.toISOString().slice(0, 10);
}

/**
 * Generate RFC 5545 compliant .ics calendar content for all dated tasks.
 */
export function buildIcsCalendar(tasks: ExportableRadarTask[], now: Date = new Date()): {
  content: string;
  eventCount: number;
} {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Google Drive//AI Action Radar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:AI Action Radar Deadlines',
  ];

  let eventCount = 0;
  for (const t of tasks) {
    if (!t.dueDate) continue;
    const day = t.dueDate.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    eventCount += 1;

    const descParts = [
      t.description?.trim(),
      `Source: ${t.sourceFileName}${t.sourcePageNumber ? ` (Page ${t.sourcePageNumber})` : ''}`,
      `Category: ${t.category} | Priority: ${t.priority} | Origin: ${
        t.origin === 'DOCUMENT_FACT' ? 'Document Fact' : 'AI Suggestion'
      }`,
      t.sourceQuote?.trim() ? `Quote: "${t.sourceQuote.trim()}"` : '',
    ].filter(Boolean);

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:action-radar-task-${t.id}@vaultdrive.local`);
    lines.push(`DTSTAMP:${stamp}`);
    lines.push(`DTSTART;VALUE=DATE:${compactDate(day)}`);
    lines.push(`DTEND;VALUE=DATE:${compactDate(nextIsoDay(day))}`);
    lines.push(`SUMMARY:${escapeIcsText(`[${t.category}] ${t.title}`)}`);
    lines.push(`DESCRIPTION:${escapeIcsText(descParts.join('\n'))}`);
    lines.push(`STATUS:${t.status === 'COMPLETED' ? 'CANCELLED' : 'CONFIRMED'}`);
    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');
  return { content: `${lines.join('\r\n')}\r\n`, eventCount };
}

/**
 * Quote CSV cells per RFC 4180 and neutralize spreadsheet formula injection (=, +, -, @).
 */
function csvCell(raw: string | number | null | undefined): string {
  const str = String(raw ?? '');
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function buildCsvExport(tasks: ExportableRadarTask[]): string {
  const headers = [
    'ID',
    'Status',
    'Category',
    'Priority',
    'Origin',
    'Title',
    'Description',
    'Due Date',
    'Date Confidence',
    'Source Document',
    'Page',
    'Source Quote',
  ];
  const rows = tasks.map((t) =>
    [
      csvCell(t.id),
      csvCell(t.status),
      csvCell(t.category),
      csvCell(t.priority),
      csvCell(t.origin === 'DOCUMENT_FACT' ? 'Document Fact' : 'AI Suggestion'),
      csvCell(t.title),
      csvCell(t.description),
      csvCell(t.dueDate ? t.dueDate.slice(0, 10) : t.dueDateLabel ?? ''),
      csvCell(t.dateConfidence),
      csvCell(t.sourceFileName),
      csvCell(t.sourcePageNumber ?? ''),
      csvCell(t.sourceQuote ?? ''),
    ].join(','),
  );
  return [headers.map(csvCell).join(','), ...rows].join('\r\n');
}

export function buildMarkdownChecklist(tasks: ExportableRadarTask[]): string {
  const pending = tasks.filter((t) => t.status === 'PENDING');
  const completed = tasks.filter((t) => t.status === 'COMPLETED');

  const formatLine = (t: ExportableRadarTask) => {
    const check = t.status === 'COMPLETED' ? 'x' : ' ';
    const due = t.dueDate
      ? ` — **Due ${t.dueDate.slice(0, 10)}**`
      : t.dueDateLabel
        ? ` — *${t.dueDateLabel}*`
        : '';
    const src = `${t.sourceFileName}${t.sourcePageNumber ? ` p.${t.sourcePageNumber}` : ''}`;
    const origin = t.origin === 'DOCUMENT_FACT' ? 'Fact' : 'AI Tip';
    return `- [${check}] **${t.title}** (${t.category} · ${t.priority} · ${origin})${due}\n  - Source: ${src}${
      t.sourceQuote ? `\n  - Quote: "${t.sourceQuote}"` : ''
    }`;
  };

  const sections: string[] = [
    '# AI Action Radar — Task Checklist',
    '',
    `Exported: ${new Date().toISOString().slice(0, 10)} · ${pending.length} pending · ${completed.length} completed`,
    '',
    '## Pending Tasks',
    '',
    ...(pending.length > 0 ? pending.map(formatLine) : ['_No pending tasks._']),
    '',
    '## Completed Tasks',
    '',
    ...(completed.length > 0 ? completed.map(formatLine) : ['_No completed tasks yet._']),
    '',
  ];
  return sections.join('\n');
}

export function triggerTextDownload(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: `${mimeType};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
