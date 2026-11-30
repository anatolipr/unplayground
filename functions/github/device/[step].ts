// Cloudflare Pages Function: relays GitHub's OAuth device flow for the page
// (github.com's endpoints send no CORS headers). Same-origin only; the
// device flow needs no client secret, and the token is not stored here.
//   POST /github/device/code   -> GitHub's device code response
//   POST /github/device/token  { device_code } -> GitHub's token response
type Env = { GITHUB_CLIENT_ID?: string; GITHUB_SCOPE?: string };

export const onRequestPost = async ({ request, params, env }: { request: Request; params: { step: string }; env: Env }) => {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) return Response.json({ error: "origin not allowed" }, { status: 403 });
  if (!env.GITHUB_CLIENT_ID) return Response.json({ error: "GITHUB_CLIENT_ID is not set" }, { status: 501 });
  const form = (p: Record<string, string>) => ({
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(p),
  });
  let r: Response;
  if (params.step === "code") {
    r = await fetch("https://github.com/login/device/code", form({ client_id: env.GITHUB_CLIENT_ID, scope: env.GITHUB_SCOPE ?? "repo" }));
  } else if (params.step === "token") {
    const { device_code } = (await request.json().catch(() => ({}))) as { device_code?: string };
    if (!device_code) return Response.json({ error: "device_code missing" }, { status: 400 });
    r = await fetch("https://github.com/login/oauth/access_token", form({
      client_id: env.GITHUB_CLIENT_ID, device_code, grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    }));
  } else return Response.json({ error: "unknown step" }, { status: 404 });
  return new Response(await r.text(), { status: r.status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
};
