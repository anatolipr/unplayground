// Cloudflare Pages Function: is "Sign in with GitHub" (device flow) configured?
// Set GITHUB_CLIENT_ID (a GitHub OAuth App with Device Flow enabled) in the Pages project's settings.
export const onRequestGet = ({ env }: { env: { GITHUB_CLIENT_ID?: string; GITHUB_SCOPE?: string } }) =>
  Response.json({ enabled: !!env.GITHUB_CLIENT_ID, scope: env.GITHUB_SCOPE ?? "repo" }, { headers: { "Cache-Control": "no-store" } });
