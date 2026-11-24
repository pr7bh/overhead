// Explains what went wrong with the browser's location request, and how to fix it.
const OTHER = 'You can also pick on the map or type coordinates.';

/** `code` is the GeolocationPositionError code, `permission` the Permissions API state. */
export function locateHelp(code, permission) {
  if (permission === 'denied') {
    return `Your browser is blocking location for this page. Click the icon to the left of the address, set Location to Allow, and it will try again. ${OTHER}`;
  }
  if (code === 1 && permission === 'prompt') {
    return `The permission prompt was closed. Press the button again and choose Allow. ${OTHER}`;
  }
  if (permission === 'granted') {
    return `This page is allowed, but your computer did not give a location. On a Mac, open System Settings, Privacy & Security, Location Services, and turn it on for your browser. ${OTHER}`;
  }
  return code === 1
    ? `Location was refused. Allow it for this page in your browser, and for your browser in your computer’s privacy settings. ${OTHER}`
    : `Your location could not be found. ${OTHER}`;
}

export const WAITING_FOR_PROMPT = 'Still waiting for permission. Look for a location prompt, or a small location icon at the right end of the address bar, and choose Allow.';
/** Worth a second, more patient try: no fix yet, rather than a refusal. */
export const canRetry = (code) => code === 2 || code === 3;
