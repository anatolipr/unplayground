// GitHub access for importing private repositories: a token, either pasted
// (a personal access token) or from "Sign in with GitHub" (the OAuth device
// flow, relayed by services/wisp because GitHub's token endpoints send no
// CORS headers). The token stays in this tab (sessionStorage) unless
// "remember" puts it in localStorage. It is only sent to api.github.com.

const KEY = "unkernel-ide.github-token";

export type GitHubUser = { login: string; name?: string };

export function getToken(): string | undefined {
  return sessionStorage.getItem(KEY) ?? localStorage.getItem(KEY) ?? undefined;
}

export function setToken(token: string | undefined, remember = false) {
  sessionStorage.removeItem(KEY);
  localStorage.removeItem(KEY);
  if (token) (remember ? localStorage : sessionStorage).setItem(KEY, token);
}

export async function whoAmI(token = getToken()): Promise<GitHubUser | undefined> {
  if (!token) return undefined;
  const r = await fetch("https://api.github.com/user", { headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" } });
  if (!r.ok) throw new Error(`GitHub rejected the token: ${r.status}`);
  return r.json();
}

/** The relay's base URL: ?auth=URL, else the Wisp server's (ws -> http). */
export function relayUrl(wisp?: string): string | undefined {
  const explicit = new URLSearchParams(location.search).get("auth");
  if (explicit) return explicit.replace(/\/+$/, "");
  if (!wisp) return undefined;
  const u = new URL(wisp);
  u.protocol = u.protocol === "wss:" ? "https:" : "http:";
  return u.origin;
}

export async function deviceFlowAvailable(relay: string | undefined): Promise<boolean> {
  if (!relay) return false;
  try {
    const r = await fetch(`${relay}/github/config`);
    return r.ok && (await r.json()).enabled === true;
  } catch {
    return false;
  }
}

export type DeviceCode = { user_code: string; verification_uri: string; device_code: string; interval: number; expires_in: number };

/**
 * Run the device flow: `show` gets the code to enter at github.com/login/device.
 * Resolves with the token once the user approves (or rejects on deny/expiry/abort).
 */
export async function signInWithDeviceFlow(relay: string, show: (c: DeviceCode) => void, signal?: AbortSignal): Promise<string> {
  const post = async (path: string, body?: object) => {
    const r = await fetch(`${relay}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}), signal });
    return r.json();
  };
  const code = (await post("/github/device/code")) as DeviceCode & { error?: string; error_description?: string };
  if (!code.device_code) throw new Error(code.error_description ?? code.error ?? "no device code");
  show(code);
  let interval = (code.interval || 5) * 1000;
  const deadline = Date.now() + code.expires_in * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, interval));
    signal?.throwIfAborted();
    const t = await post("/github/device/token", { device_code: code.device_code });
    if (t.access_token) return t.access_token as string;
    if (t.error === "authorization_pending") continue;
    if (t.error === "slow_down") {
      interval += 5000;
      continue;
    }
    throw new Error(t.error_description ?? t.error ?? "sign-in failed");
  }
  throw new Error("the code expired");
}
