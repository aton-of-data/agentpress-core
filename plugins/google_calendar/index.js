import { connectionToken, definePressPlugin, googleAccount } from '../../packages/core/src/sdk.js'
import { createEvent, fetchFreeBusy } from './logic.js'

/**
 * A client's Google Calendar, connected with one click. It has no tools of its
 * own: other plugins use `ctx.press.calendar` (meetings does).
 */
export default definePressPlugin({
  id: 'google_calendar',
  name: 'Google Agenda',
  description: 'Conecta a agenda de uma pessoa. Os agentes passam a ver os horários ocupados e a criar reuniões com convite do próprio Google.',
  version: '1.0.0',
  category: 'integrações',
  defaultEnabled: true,
  permissions: ['network:oauth2.googleapis.com', 'network:www.googleapis.com'],
  connection: {
    label: 'Google Agenda',
    provider: 'google',
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    revokeUrl: 'https://oauth2.googleapis.com/revoke',
    scopes: [
      'https://www.googleapis.com/auth/userinfo.email',
      'https://www.googleapis.com/auth/calendar.events',
      'https://www.googleapis.com/auth/calendar.freebusy',
    ],
    authorizeParams: { access_type: 'offline', prompt: 'consent' },
    setupUrl: 'https://console.cloud.google.com/apis/credentials',
    account: googleAccount,
  },
  settings: [{ key: 'calendar_id', label: 'Calendário', type: 'string', default: 'primary', help: 'primary é a agenda principal da conta conectada.' }],
  setup(ctx) {
    const { registry } = ctx.press
    const settings = tenant => registry.settingsFor(tenant, 'google_calendar')
    const token = tenant => connectionToken(registry, tenant, 'google_calendar')
    /** `fetch` is the caller's egress-checked fetch. */
    ctx.press.calendar = {
      connected: tenant => registry.isEnabled(tenant, 'google_calendar') && !!settings(tenant).oauth_refresh_token,
      busy: async (tenant, fetch, { timeMin, timeMax }) => fetchFreeBusy(fetch, await token(tenant), { calendarId: settings(tenant).calendar_id || 'primary', timeMin, timeMax }),
      book: async (tenant, fetch, { attendees, ...event }) => createEvent(fetch, await token(tenant), {
        ...event, calendarId: settings(tenant).calendar_id || 'primary', attendees: [...attendees, settings(tenant).oauth_account],
      }),
    }
  },
})
