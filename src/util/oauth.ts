type DBType = D1Database;

function base64url(buf: ArrayBuffer) {
  let s = btoa(String.fromCharCode(...new Uint8Array(buf)));
  return s.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function sha256(input: string) {
  const enc = new TextEncoder();
  const data = enc.encode(input);
  const hash = await crypto.subtle.digest('SHA-256', data);
  return base64url(hash);
}

function randomString(bytes = 32) {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return base64url(arr.buffer);
}


function buildRedirectURL(req: Request, path: string, provider: 'google' | 'microsoft') {
  const origin = new URL(req.url).origin; // e.g. https://cfai-personal-assistant.cyril0442.workers.dev
  const u = new URL(path, origin);
  u.searchParams.set('provider', provider);
  return u.toString();
}

export async function buildGoogleAuthUrl(req: Request, env: Env) {
  const clientId = await getSecret(env, 'GOOGLE_CLIENT_ID');
  const scope = env.OAUTH_PROVIDER_SCOPES_GOOGLE || 'openid email profile https://www.googleapis.com/auth/calendar';
  const state = randomString(24);
  const codeVerifier = randomString(64);
  const codeChallenge = await sha256(codeVerifier);
  const redirect_uri = buildRedirectURL(req, env.OAUTH_REDIRECT_PATH || '/oauth/callback', 'google');

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri,
    response_type: 'code',
    scope,
    state,
    access_type: 'offline',
    prompt: 'consent',
    code_challenge: codeChallenge,
    code_challenge_method: 'S256'
  });

  const url = `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  return { url, state, codeVerifier };
}

export async function handleGoogleCallback(env: Env, url: URL) {
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  if (!code || !state) return { ok: false, error: 'Missing code or state' };

  const row = await env.DB.prepare('SELECT code_verifier FROM oauth_sessions WHERE state = ? AND provider = ?')
    .bind(state, 'google').first<{ code_verifier: string }>();
  if (!row?.code_verifier) return { ok: false, error: 'Unknown state' };

  const client_id = await getSecret(env, 'GOOGLE_CLIENT_ID');
  const client_secret = await getSecret(env, 'GOOGLE_CLIENT_SECRET');
  const redirect_uri = buildRedirectURL(new Request(url.toString()), env.OAUTH_REDIRECT_PATH || '/oauth/callback', 'google');

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri,
    client_id,
    client_secret,
    code_verifier: row.code_verifier
  });

  const resp = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body
  });
  if (!resp.ok) return { ok: false, error: 'Token exchange failed' };
  const data = await resp.json<{
    access_token: string, refresh_token?: string, expires_in: number
  }>();

  const expiresAt = Math.floor(Date.now() / 1000) + (data.expires_in ?? 3600);
  await env.DB.prepare(
    'UPDATE oauth_sessions SET access_token=?, refresh_token=COALESCE(?, refresh_token), expires_at=? WHERE state=? AND provider=?'
  ).bind(data.access_token, data.refresh_token ?? null, expiresAt, state, 'google').run();

  return { ok: true, accessToken: data.access_token, refreshToken: data.refresh_token ?? null, expiresAt };
}

export async function buildMicrosoftAuthUrl(req: Request, env: Env) {
  const clientId = await getSecret(env, 'MICROSOFT_CLIENT_ID');
  const scope = env.OAUTH_PROVIDER_SCOPES_MS || 'openid email profile offline_access Calendars.ReadWrite';
  const state = randomString(24);
  const codeVerifier = randomString(64);
  const codeChallenge = await sha256(codeVerifier);
  const redirect_uri = buildRedirectURL(req, env.OAUTH_REDIRECT_PATH || '/oauth/callback', 'microsoft');

  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri,
    response_mode: 'query',
    scope,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256'
  });

  const url = `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?${params.toString()}`;
  return { url, state, codeVerifier };
}

export async function handleMicrosoftCallback(env: Env, url: URL) {
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  if (!code || !state) return { ok: false, error: 'Missing code or state' };

  const row = await env.DB.prepare('SELECT code_verifier FROM oauth_sessions WHERE state = ? AND provider = ?')
    .bind(state, 'microsoft').first<{ code_verifier: string }>();
  if (!row?.code_verifier) return { ok: false, error: 'Unknown state' };

  const client_id = await getSecret(env, 'MICROSOFT_CLIENT_ID');
  const client_secret = await getSecret(env, 'MICROSOFT_CLIENT_SECRET');
  const redirect_uri = buildRedirectURL(new Request(url.toString()), env.OAUTH_REDIRECT_PATH || '/oauth/callback', 'microsoft');

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri,
    client_id,
    client_secret,
    code_verifier: row.code_verifier
  });

  const resp = await fetch('https://login.microsoftonline.com/common/oauth2/v2.0/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body
  });
  if (!resp.ok) return { ok: false, error: 'Token exchange failed' };
  const data = await resp.json<{
    access_token: string, refresh_token?: string, expires_in: number
  }>();

  const expiresAt = Math.floor(Date.now() / 1000) + (data.expires_in ?? 3600);
  await env.DB.prepare(
    'UPDATE oauth_sessions SET access_token=?, refresh_token=COALESCE(?, refresh_token), expires_at=? WHERE state=? AND provider=?'
  ).bind(data.access_token, data.refresh_token ?? null, expiresAt, state, 'microsoft').run();

  return { ok: true, accessToken: data.access_token, refreshToken: data.refresh_token ?? null, expiresAt };
}


export async function getTokenFromDb(DB: DBType, _sessionId: string | undefined, provider: 'google' | 'microsoft', env?: Env) {
  let row = await DB.prepare(
    'SELECT state, access_token, refresh_token, expires_at FROM oauth_sessions WHERE provider = ? ORDER BY expires_at DESC LIMIT 1'
  ).bind(provider).first<{ state: string, access_token: string | null, refresh_token: string | null, expires_at: number | null }>();

  if (!row) return null;

  const now = Math.floor(Date.now() / 1000);
  if (row.access_token && row.expires_at && row.expires_at - now > 60) {
    return { accessToken: row.access_token, refreshToken: row.refresh_token, expiresAt: row.expires_at };
  }

  if (!env || !row.refresh_token) return null;

  if (provider === 'google') {
    const client_id = await getSecret(env, 'GOOGLE_CLIENT_ID');
    const client_secret = await getSecret(env, 'GOOGLE_CLIENT_SECRET');

    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: row.refresh_token,
      client_id, client_secret
    });

    const resp = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body
    });
    if (!resp.ok) return null;
    const data = await resp.json<{ access_token: string, expires_in: number }>();
    const expiresAt = Math.floor(Date.now() / 1000) + (data.expires_in ?? 3600);
    await DB.prepare('UPDATE oauth_sessions SET access_token=?, expires_at=? WHERE state=?')
      .bind(data.access_token, expiresAt, row.state).run();
    return { accessToken: data.access_token, refreshToken: row.refresh_token, expiresAt };
  }

  if (provider === 'microsoft') {
    const client_id = await getSecret(env, 'MICROSOFT_CLIENT_ID');
    const client_secret = await getSecret(env, 'MICROSOFT_CLIENT_SECRET');

    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: row.refresh_token,
      client_id, client_secret
    });

    const resp = await fetch('https://login.microsoftonline.com/common/oauth2/v2.0/token', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body
    });
    if (!resp.ok) return null;
    const data = await resp.json<{ access_token: string, expires_in: number }>();
    const expiresAt = Math.floor(Date.now() / 1000) + (data.expires_in ?? 3600);
    await DB.prepare('UPDATE oauth_sessions SET access_token=?, expires_at=? WHERE state=?')
      .bind(data.access_token, expiresAt, row.state).run();
    return { accessToken: data.access_token, refreshToken: row.refresh_token, expiresAt };
  }

  return null;
}

async function getSecret(env: Env, key: string) {
  const v = (env as any)[key];
  if (!v) throw new Error(`Missing secret ${key}`);
  return v as string;
}
