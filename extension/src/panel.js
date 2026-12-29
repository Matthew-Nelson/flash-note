// The manifest names the one site this extension may reach, so the address is read from there.
const { host_permissions: origins } = chrome.runtime.getManifest();
const app = document.getElementById('app');
const noAccess = document.getElementById('no-access');

// Without this access, which people and administrators can withhold, Chrome keeps the
// session cookie from the frame, and signing in would fail with no explanation.
async function show() {
  const allowed = await chrome.permissions.contains({ origins });
  if (allowed && !app.src) app.src = new URL('/dashboard', origins[0].replace('*', '')).href;
  app.hidden = !allowed;
  noAccess.hidden = allowed;
}

chrome.permissions.onAdded.addListener(show);
chrome.permissions.onRemoved.addListener(show);
show();
