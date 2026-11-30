// When the live interviewer gets a chance to speak without being asked. Pure: the page feeds it the clock and what
// it knows, every half second. A check-in is cheap (the interviewer may stay silent, and the server skips the model
// when nothing is new), but each one is still a model call, so they are spaced out and only follow something new.

export interface TurnClock {
  now: number;
  speaking: boolean;          // the mic hears speech right now
  busy: boolean;              // a turn or a clip upload is in flight
  lastSpeech: number;         // when speech was last heard (0: never)
  lastWords: number;          // when a transcribed clip last landed
  lastBoard: number;          // when the board last changed
  lastCheck: number;          // when the interviewer last had a chance to speak (asked or automatic)
}

export const QUIET_MS = 1_800;        // after your words land, this much silence counts as a pause
export const DRAWING_MS = 90_000;     // drawing in silence this long: give the interviewer a look
export const MIN_GAP_MS = 8_000;      // never two check-ins closer than this

export function shouldCheckIn(c: TurnClock): boolean {
  if (c.speaking || c.busy || c.now - c.lastCheck < MIN_GAP_MS) return false;
  const quiet = c.now - c.lastSpeech >= QUIET_MS;
  if (c.lastWords > c.lastCheck && quiet) return true;                       // you finished a thought
  return c.lastBoard > c.lastCheck && c.now - c.lastCheck >= DRAWING_MS && c.now - c.lastSpeech >= 20_000;
}
