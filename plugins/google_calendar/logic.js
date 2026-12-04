import { googleJson } from '../../packages/core/src/sdk.js'

export async function fetchFreeBusy(fetchFn, token, { calendarId = 'primary', timeMin, timeMax }) {
  const data = await googleJson(fetchFn, token, 'https://www.googleapis.com/calendar/v3/freeBusy', {
    method: 'POST', body: { timeMin, timeMax, items: [{ id: calendarId }] },
  })
  return data.calendars?.[calendarId]?.busy ?? []
}

export async function createEvent(fetchFn, token, { calendarId = 'primary', id, summary, start, end, timeZone, attendees, location, meet }) {
  const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events?sendUpdates=all&conferenceDataVersion=1`
  return googleJson(fetchFn, token, url, {
    method: 'POST',
    body: {
      summary: String(summary).slice(0, 200),
      start: { dateTime: start, timeZone },
      end: { dateTime: end, timeZone },
      ...(id ? { id } : {}),
      ...(location ? { location } : {}),
      ...(meet ? { conferenceData: { createRequest: { requestId: id ?? start, conferenceSolutionKey: { type: 'hangoutsMeet' } } } } : {}),
      attendees: [...new Set((attendees ?? []).filter(Boolean))].map(email => ({ email })),
    },
  })
}
