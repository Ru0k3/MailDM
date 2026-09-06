import { decryptSecret } from '../security/index.js';
import { makeGmailAdapter } from '../gmail/service.js';
import { makeGithubAdapter } from '../github/service.js';
import { makeSummarizer } from './index.js';
import { buildUnreadWeekQuery } from '../gmail/query.js';

export class PipelineError extends Error {
  constructor(code, message, cause = undefined) { super(message, { cause }); this.name = 'PipelineError'; this.code = code; }
}

function isAuthFailure(error) {
  const text = `${error?.code ?? ''} ${error?.response?.status ?? ''} ${error?.message ?? ''}`.toLowerCase();
  return text.includes('401') || text.includes('unauthorized') || text.includes('invalid_grant') || text.includes('refresh token');
}

export async function runSummaryForUser({ discordUserId, store, env = process.env, fetchImpl = fetch, gmailAdapterFactory = makeGmailAdapter, githubAdapterFactory = makeGithubAdapter, summarizerFactory = makeSummarizer, autoRecord = false }) {
  const accounts = await store.listGmailAccounts(discordUserId);
  const githubAccounts = store.listGithubAccounts ? await store.listGithubAccounts(discordUserId) : [];
  if (!accounts.length && !githubAccounts.length) throw new PipelineError('NO_ACCOUNT', 'No connected accounts found. Use `/connect` for Gmail or `/connect-github` for GitHub.');
  const settings = await store.getSettings(discordUserId);
  const emails = [];
  const authFailures = [];
  const accountItemsToRecord = [];
  const githubItemsToRecord = [];

  for (const account of accounts) {
    if (account.reauthRequired) { authFailures.push(account); continue; }
    try {
      const query = buildUnreadWeekQuery({ timeZone: settings.timezone ?? 'UTC' });
      const fetched = await gmailAdapterFactory({ account, env }).listRecentMessages({ maxResults: 10, query });
      const processedSet = store.getProcessedExternalIds ? await store.getProcessedExternalIds(account.id) : new Set();
      const newMessages = fetched.filter((msg) => msg.id && !processedSet.has(msg.id));
      console.log('Summary account diagnostic', {
        discordUserId,
        accountId: account.id,
        accountEmail: account.email,
        query,
        rawMessageCount: fetched.length,
        processedMessageCount: processedSet.size,
        newMessageCount: newMessages.length
      });
      emails.push(...newMessages);
      if (newMessages.length) {
        accountItemsToRecord.push({ accountId: account.id, externalIds: newMessages.map((msg) => msg.id) });
      }
    } catch (error) {
      if (isAuthFailure(error)) {
        await store.markAccountReauthRequired(discordUserId, account.email);
        authFailures.push(account);
      } else throw new PipelineError('GMAIL_FAILURE', `Could not read Gmail account ${account.email}.`, error);
    }
  }

  for (const account of githubAccounts) {
    if (account.reauthRequired) { authFailures.push(account); continue; }
    try {
      const fetched = await githubAdapterFactory({ account, env, fetchImpl }).listRecentNotifications({ timezone: settings.timezone ?? 'UTC' });
      const processedSet = store.getProcessedGithubExternalIds ? await store.getProcessedGithubExternalIds(account.id) : new Set();
      const newNotifications = fetched.filter((notification) => notification.id && !processedSet.has(notification.id));
      console.log('Summary GitHub account diagnostic', { discordUserId, accountId: account.id, username: account.username, rawCount: fetched.length, processedCount: processedSet.size, newCount: newNotifications.length });
      emails.push(...newNotifications);
      if (newNotifications.length) githubItemsToRecord.push({ accountId: account.id, externalIds: newNotifications.map((notification) => notification.id) });
    } catch (error) {
      if (isAuthFailure(error) || error.status === 401 || error.status === 403) {
        if (store.markGithubAccountReauthRequired) await store.markGithubAccountReauthRequired(discordUserId, account.username);
        authFailures.push(account);
      } else throw new PipelineError('GITHUB_FAILURE', `Could not fetch GitHub notifications for ${account.username}.`, error);
    }
  }

  const recordProcessedItems = async () => {
    if (store.recordProcessedItems) {
      for (const item of accountItemsToRecord) {
        await store.recordProcessedItems(item.accountId, item.externalIds);
      }
    }
    if (store.recordProcessedGithubItems) {
      for (const item of githubItemsToRecord) await store.recordProcessedGithubItems(item.accountId, item.externalIds);
    }
  };

  console.log('Summary final diagnostic', {
    discordUserId,
    accountCount: accounts.length + githubAccounts.length,
    finalMessageCount: emails.length,
    finalCountPassedToSummarizer: emails.length
  });

  if (authFailures.length && !emails.length) {
    const message = accounts.length && !githubAccounts.length ? 'Gmail authorization needs to be renewed.' : 'Authorization needs to be renewed.';
    throw new PipelineError('REAUTH_REQUIRED', message);
  }
  if (!emails.length) {
    if (autoRecord) await recordProcessedItems();
    const summary = !accounts.length && githubAccounts.length
      ? 'You have no new unread notifications since your last summary.'
      : accounts.length && githubAccounts.length
      ? 'You have no new unread emails or notifications since your last summary.'
      : 'You have no new unread emails since your last summary.';
    return { summary, authFailures, newEmailCount: 0, recordProcessedItems };
  }

  const activeCredential = store.getActiveAiCredential ? await store.getActiveAiCredential(discordUserId) : null;
  const effectiveSettings = activeCredential
    ? { ...settings, aiProvider: activeCredential.provider, aiModel: activeCredential.activeModel, baseUrl: activeCredential.baseUrl, aiApiKey: decryptSecret(activeCredential.encryptedApiKey, env.SESSION_SECRET) }
    : { ...settings, aiApiKey: decryptSecret(settings.aiApiKey, env.SESSION_SECRET) };
  if (!effectiveSettings.aiApiKey) throw new PipelineError('NO_AI_PROVIDER', 'No AI provider is configured. Add a key with `/set-ai-key`, then choose a model with `/models`.');
  let summary;
  try {
    summary = await summarizerFactory(effectiveSettings, env, fetchImpl).summarize(emails);
  } catch (error) {
    const code = error?.code === 'AI_AUTH_FAILURE' ? 'AI_AUTH_FAILURE' : 'AI_FAILURE';
    console.error('AI provider request failed before PipelineError wrapping', {
      code,
      status: error?.status ?? error?.response?.status,
      responseBody: error?.responseBody ?? error?.response?.data,
      message: error?.message,
      cause: error?.cause
    });
    throw new PipelineError(code, code === 'AI_AUTH_FAILURE' ? 'The configured AI key was rejected.' : 'The configured AI provider rejected or rate-limited the request.', error);
  }

  if (autoRecord) await recordProcessedItems();
  return { summary: summary || 'No summary was returned.', authFailures, newEmailCount: emails.length, recordProcessedItems };
}
