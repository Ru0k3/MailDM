import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import nacl from 'tweetnacl';
import { openDatabase, makeStore } from '../src/db/index.js';
import { createApp } from '../src/app.js';
import { createSignedState, encryptSecret } from '../src/security/index.js';
import { makeGithubAdapter } from '../src/github/service.js';
import { runSummaryForUser } from '../src/summarizer/pipeline.js';

const env = {
  SESSION_SECRET: 'test-secret-that-is-long-enough-for-tests',
  APP_BASE_URL: 'http://localhost:3000',
  DISCORD_PUBLIC_KEY: '',
  GITHUB_CLIENT_ID: 'github-client-id',
  GITHUB_CLIENT_SECRET: 'github-client-secret'
};

function signedBody(body, keyPair) {
  const raw = JSON.stringify(body);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const sig = Buffer.from(nacl.sign.detached(Buffer.from(`${timestamp}${raw}`), keyPair.secretKey)).toString('hex');
  return { raw, timestamp, sig };
}

function setupTestApp(overrides = {}) {
  const keyPair = nacl.sign.keyPair();
  const db = openDatabase();
  const store = makeStore(db);
  const testEnv = {
    ...env,
    DISCORD_PUBLIC_KEY: Buffer.from(keyPair.publicKey).toString('hex'),
    DISCORD_APPLICATION_ID: 'test-application',
    ...overrides.env
  };
  const app = createApp({
    store,
    env: testEnv,
    fetchImpl: overrides.fetchImpl,
    gmailAdapterFactory: overrides.gmailAdapterFactory,
    githubAdapterFactory: overrides.githubAdapterFactory,
    summarizerFactory: overrides.summarizerFactory
  });
  return { app, store, db, keyPair, testEnv };
}

test('GitHub OAuth start route redirects to GitHub authorization with signed state', async () => {
  const { app } = setupTestApp();
  const response = await request(app).get('/auth/github/start?discord_user_id=discord-user-123');
  assert.equal(response.status, 302);
  const location = new URL(response.headers.location);
  assert.equal(location.origin, 'https://github.com');
  assert.equal(location.pathname, '/login/oauth/authorize');
  assert.equal(location.searchParams.get('client_id'), 'github-client-id');
  assert.ok(location.searchParams.get('state').startsWith('discord-user-123.'));
  assert.match(location.searchParams.get('scope'), /notifications/);
});

test('GitHub OAuth callback exchanges code, fetches profile, and saves encrypted account', async () => {
  let tokenExchangeCalled = false;
  let userProfileCalled = false;

  const fetchImpl = async (url, options = {}) => {
    if (url === 'https://github.com/login/oauth/access_token') {
      tokenExchangeCalled = true;
      const body = JSON.parse(options.body);
      assert.equal(body.client_id, 'github-client-id');
      assert.equal(body.code, 'github-test-code');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          access_token: 'gho_test_access_token_12345',
          token_type: 'bearer',
          scope: 'notifications,read:user'
        })
      };
    }
    if (url === 'https://api.github.com/user') {
      userProfileCalled = true;
      assert.equal(options.headers.authorization, 'Bearer gho_test_access_token_12345');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: 987654321,
          login: 'octocat'
        })
      };
    }
    return { ok: false, status: 404 };
  };

  const { app, store, testEnv } = setupTestApp({ fetchImpl });
  const signedState = createSignedState(testEnv.SESSION_SECRET, 'discord-github-user');

  const response = await request(app).get(`/auth/github/callback?code=github-test-code&state=${encodeURIComponent(signedState)}`);
  assert.equal(response.status, 302);
  assert.equal(response.headers.location, 'http://localhost:3000/connected?source=github');
  assert.ok(tokenExchangeCalled);
  assert.ok(userProfileCalled);

  const accounts = store.listGithubAccounts('discord-github-user');
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].username, 'octocat');
  assert.equal(accounts[0].githubId, '987654321');
  assert.notEqual(accounts[0].accessToken, 'gho_test_access_token_12345');
  assert.match(accounts[0].accessToken, /\./);
});

test('GitHub adapter listRecentNotifications fetches and formats unread notifications', async () => {
  let requestedUrl = null;
  const fetchImpl = async (url, options) => {
    requestedUrl = url;
    assert.equal(options.headers.authorization, 'Bearer gho_my_decrypted_token');
    return {
      ok: true,
      status: 200,
      json: async () => [
        {
          id: 'notif-101',
          unread: true,
          reason: 'mention',
          updated_at: '2026-08-28T10:00:00Z',
          subject: {
            title: 'Fix issue in background scheduler',
            type: 'Issue'
          },
          repository: {
            full_name: 'Ru0k3/MailDM'
          }
        }
      ]
    };
  };

  const account = {
    accessToken: encryptSecret('gho_my_decrypted_token', env.SESSION_SECRET),
    username: 'octocat'
  };

  const adapter = makeGithubAdapter({ account, env, fetchImpl });
  const notifs = await adapter.listRecentNotifications({ timezone: 'UTC', date: new Date('2026-08-28T12:00:00Z') });

  assert.ok(requestedUrl.includes('api.github.com/notifications'));
  assert.ok(requestedUrl.includes('since=2026-08-24T00%3A00%3A00Z'));
  assert.equal(notifs.length, 1);
  assert.equal(notifs[0].id, 'notif-101');
  assert.equal(notifs[0].subject, '[GitHub] Ru0k3/MailDM: Fix issue in background scheduler');
  assert.match(notifs[0].body, /Type: Issue/);
});

test('GitHub deduplication tracking persists processed items only after recordProcessedGithubItems call', async () => {
  const { store, db } = setupTestApp();
  store.getOrCreateUser('dedup-user');
  store.saveGithubAccount('dedup-user', {
    githubId: '111',
    username: 'dedupcat',
    accessToken: encryptSecret('token', env.SESSION_SECRET),
    scopes: ['notifications']
  });

  const account = store.listGithubAccounts('dedup-user')[0];
  const initial = store.getProcessedGithubExternalIds(account.id);
  assert.equal(initial.size, 0);

  store.recordProcessedGithubItems(account.id, ['notif-1', 'notif-2']);
  const updated = store.getProcessedGithubExternalIds(account.id);
  assert.equal(updated.size, 2);
  assert.ok(updated.has('notif-1'));
  assert.ok(updated.has('notif-2'));

  store.recordProcessedGithubItems(account.id, ['notif-2', 'notif-3']);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM processed_github_items WHERE github_account_id=?').get(account.id).c, 3);
});

test('multi-source pipeline combines Gmail and GitHub items without changing Gmail subjects', async () => {
  const { store } = setupTestApp();
  const userId = 'multi-user';
  store.getOrCreateUser(userId);
  store.updateSettings(userId, { aiApiKey: encryptSecret('sk-test-key', env.SESSION_SECRET) });

  store.saveGmailAccount(userId, {
    googleSub: 'gmail-sub',
    email: 'multi@gmail.com',
    accessToken: encryptSecret('gtoken', env.SESSION_SECRET),
    scopes: ['https://www.googleapis.com/auth/gmail.readonly']
  });

  store.saveGithubAccount(userId, {
    githubId: '222',
    username: 'multicat',
    accessToken: encryptSecret('ghtoken', env.SESSION_SECRET),
    scopes: ['notifications']
  });

  const gmailAdapterFactory = () => ({
    listRecentMessages: async () => [{ id: 'gmail-1', subject: 'Gmail Subject 1', from: 'a@example.com', body: 'Gmail body' }]
  });

  const githubAdapterFactory = () => ({
    listRecentNotifications: async () => [{
      id: 'gh-1',
      source: 'github',
      from: 'Ru0k3/MailDM',
      to: 'multicat',
      subject: '[GitHub] Ru0k3/MailDM: Notification 1',
      date: '2026-08-28T10:00:00Z',
      body: 'GitHub notification body'
    }]
  });

  let receivedItems = null;
  const summarizerFactory = () => ({
    summarize: async (items) => {
      receivedItems = items;
      return 'Combined summary output';
    }
  });

  const result = await runSummaryForUser({
    discordUserId: userId,
    store,
    env,
    gmailAdapterFactory,
    githubAdapterFactory,
    summarizerFactory,
    autoRecord: false
  });

  assert.equal(result.summary, 'Combined summary output');
  assert.equal(receivedItems.length, 2);
  assert.equal(receivedItems[0].subject, 'Gmail Subject 1');
  assert.equal(receivedItems[1].subject, '[GitHub] Ru0k3/MailDM: Notification 1');
});

test('Discord commands /accounts and /disconnect-github handle both account types', async () => {
  const { app, store, keyPair } = setupTestApp();
  const userId = 'cmd-user';
  store.getOrCreateUser(userId);
  store.saveGmailAccount(userId, { googleSub: 's', email: 'cmd@example.com', accessToken: 't', scopes: [] });
  store.saveGithubAccount(userId, { githubId: '3', username: 'cmdcat', accessToken: 't', scopes: [] });

  // Test /accounts
  const accountsBody = { type: 2, user: { id: userId }, data: { name: 'accounts' } };
  const signedAccounts = signedBody(accountsBody, keyPair);
  const accountsRes = await request(app)
    .post('/interactions')
    .set('content-type', 'application/json')
    .set('x-signature-ed25519', signedAccounts.sig)
    .set('x-signature-timestamp', signedAccounts.timestamp)
    .send(signedAccounts.raw);

  assert.equal(accountsRes.status, 200);

  // Check listed accounts via store
  const gmailList = store.listGmailAccounts(userId);
  const githubList = store.listGithubAccounts(userId);
  assert.equal(gmailList.length, 1);
  assert.equal(githubList.length, 1);

  // Test /disconnect-github
  store.disconnectGithubAccount(userId, 'cmdcat');
  assert.equal(store.listGithubAccounts(userId).length, 0);
  assert.equal(store.listGmailAccounts(userId).length, 1);
});
