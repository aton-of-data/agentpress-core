/** UTC timestamp in the store's text format (`YYYY-MM-DD HH:MM:SS`), so deadlines compare as text. */
export function utcStamp(ms = Date.now()) {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ')
}
