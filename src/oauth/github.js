import { createSignedState, verifySignedState, encryptSecret } from '../security/index.js';

export const GITHUB_NOTIFICATIONS_SCOPE = 'notifications,read:user';

export function registerGithubRoutes(app, { store, env = process.env, fetchImpl = fetch }) {
  app.get('/auth/github/start', (req, res) => {
    const discordUserId = String(req.query.discord_user_id ?? '');
    if (!discordUserId) return res.status(400).send('Missing discord_user_id');
    const clientId = env.GITHUB_CLIENT_ID;
    if (!clientId) return res.status(500).send('GitHub OAuth client ID is not configured');
    const redirectUri = env.GITHUB_REDIRECT_URI ?? `${env.APP_BASE_URL ?? ''}/auth/github/callback`;
    const state = createSignedState(env.SESSION_SECRET, discordUserId);
    const authorizeUrl = `https://github.com/login/oauth/authorize?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&scope=${encodeURIComponent(GITHUB_NOTIFICATIONS_SCOPE)}&state=${encodeURIComponent(state)}`;
    return res.redirect(authorizeUrl);
  });

  app.get('/auth/github/callback', async (req, res) => {
    const discordUserId = verifySignedState(env.SESSION_SECRET, String(req.query.state ?? ''));
    if (!discordUserId) return res.status(400).send('Invalid OAuth state');
    if (req.query.error) return res.status(400).send(`GitHub authorization failed: ${req.query.error}`);
    const code = String(req.query.code ?? '');
    if (!code) return res.status(400).send('Missing authorization code');

    const clientId = env.GITHUB_CLIENT_ID;
    const clientSecret = env.GITHUB_CLIENT_SECRET;
    const redirectUri = env.GITHUB_REDIRECT_URI ?? `${env.APP_BASE_URL ?? ''}/auth/github/callback`;

    try {
      const tokenResponse = await fetchImpl('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json'
        },
        body: JSON.stringify({
          client_id: clientId,
          client_secret: clientSecret,
          code,
          redirect_uri: redirectUri
        })
      });

      if (!tokenResponse.ok) {
        throw new Error(`GitHub token exchange failed with status ${tokenResponse.status}`);
      }

      const tokenData = await tokenResponse.json();
      if (tokenData.error || !tokenData.access_token) {
        throw new Error(`GitHub token error: ${tokenData.error_description || tokenData.error || 'No access token'}`);
      }

      const userResponse = await fetchImpl('https://api.github.com/user', {
        headers: {
          authorization: `Bearer ${tokenData.access_token}`,
          accept: 'application/vnd.github+json',
          'user-agent': 'MailDM'
        }
      });

      if (!userResponse.ok) {
        throw new Error(`GitHub user profile fetch failed with status ${userResponse.status}`);
      }

      const profile = await userResponse.json();
      await store.saveGithubAccount(discordUserId, {
        githubId: String(profile.id),
        username: profile.login,
        accessToken: encryptSecret(tokenData.access_token, env.SESSION_SECRET),
        refreshToken: tokenData.refresh_token ? encryptSecret(tokenData.refresh_token, env.SESSION_SECRET) : null,
        expiryDate: tokenData.expires_in ? Date.now() + tokenData.expires_in * 1000 : null,
        scopes: tokenData.scope ? tokenData.scope.split(',').map((s) => s.trim()) : [GITHUB_NOTIFICATIONS_SCOPE]
      });

      return res.redirect(`${env.APP_BASE_URL ?? ''}/connected?source=github`);
    } catch (error) {
      console.error('GitHub OAuth callback failed', error);
      return res.status(502).send('Could not complete GitHub authorization');
    }
  });
}
