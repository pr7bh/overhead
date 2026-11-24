// The server may be another computer with a slightly different clock.
const IGNORE_MS = 1000;

/** Moves every time in an aircraft answer onto this computer's clock. */
export function shiftTimes(data, receivedAt) {
  const by = receivedAt - data.now;
  if (!Number.isFinite(by) || Math.abs(by) < IGNORE_MS) return data;
  const move = (t) => (Number.isFinite(t) ? t + by : t);
  return {
    ...data,
    now: receivedAt,
    fetchedAt: move(data.fetchedAt),
    nextRefreshAt: move(data.nextRefreshAt),
    aircraft: data.aircraft && data.aircraft.map((a) => ({ ...a, posTime: move(a.posTime) })),
    sources: data.sources?.map((s) => ({ ...s, retryAt: move(s.retryAt) })),
  };
}
