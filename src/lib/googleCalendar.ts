import type { ActionTaskRecord } from './api.ts';

export class CalendarAuthExpiredError extends Error {
  constructor(message = 'Google Calendar session expired. Please reconnect to continue.') {
    super(message);
    this.name = 'CalendarAuthExpiredError';
  }
}

function nextIsoDay(isoDateOnly: string): string {
  const [y, m, d] = isoDateOnly.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + 1));
  return dt.toISOString().slice(0, 10);
}

function buildEventDescription(task: ActionTaskRecord): string {
  const parts: string[] = [];
  if (task.description?.trim()) parts.push(task.description.trim());
  parts.push(
    `Category: ${task.category} · Priority: ${task.priority} · Origin: ${
      task.origin === 'DOCUMENT_FACT' ? 'Document Fact' : 'AI Suggestion'
    }`,
  );
  parts.push(
    `Source: ${task.sourceFileName}${
      task.sourcePageNumber ? ` (Page ${task.sourcePageNumber})` : ''
    }`,
  );
  if (task.sourceQuote?.trim()) {
    parts.push(`Quote: "${task.sourceQuote.trim()}"`);
  }
  parts.push('Synced from Google Drive — AI Action Radar');
  return parts.join('\n\n');
}

/**
 * Create or update an all-day event on the user's primary Google Calendar
 * using the in-memory client-side OAuth access token.
 */
export async function syncTaskToGoogleCalendar(
  accessToken: string,
  task: ActionTaskRecord,
): Promise<{ eventId: string; htmlLink: string | null }> {
  if (!task.dueDate) {
    throw new Error(`"${task.title}" has no exact due date to add to Google Calendar.`);
  }
  const day = task.dueDate.slice(0, 10);
  const payload = {
    summary: `[${task.category}] ${task.title}`,
    description: buildEventDescription(task),
    start: { date: day },
    end: { date: nextIsoDay(day) },
    reminders: {
      useDefault: true,
    },
  };

  const isUpdate = Boolean(task.calendarEventId);
  const endpoint = isUpdate
    ? `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(task.calendarEventId!)}`
    : 'https://www.googleapis.com/calendar/v3/calendars/primary/events';

  let res = await fetch(endpoint, {
    method: isUpdate ? 'PATCH' : 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  // If the previously synced event was manually deleted in Google Calendar, re-create it
  if (isUpdate && res.status === 404) {
    res = await fetch('https://www.googleapis.com/calendar/v3/calendars/primary/events', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
  }

  if (res.status === 401 || res.status === 403) {
    throw new CalendarAuthExpiredError();
  }

  const data = (await res.json().catch(() => ({}))) as {
    id?: string;
    htmlLink?: string;
    error?: { message?: string };
  };

  if (!res.ok || !data.id) {
    throw new Error(data.error?.message || `Google Calendar API error (${res.status}).`);
  }

  return {
    eventId: data.id,
    htmlLink: typeof data.htmlLink === 'string' ? data.htmlLink : null,
  };
}
