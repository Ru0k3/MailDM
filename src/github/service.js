import { decryptSecret } from '../security/index.js';
import { getCurrentWeekStart } from '../gmail/query.js';

export function makeGithubAdapter({ account, env = process.env, fetchImpl = fetch }) {
  return {
    async listRecentNotifications({ timezone = 'UTC', date = new Date() } = {}) {
      const accessToken = decryptSecret(account.accessToken, env.SESSION_SECRET);
      if (!accessToken) {
        const error = new Error('Missing or invalid GitHub access token');
        error.status = 401;
        throw error;
      }

      const weekStart = getCurrentWeekStart(date, timezone);
      const sinceISO = `${weekStart}T00:00:00Z`;

      const url = `https://api.github.com/notifications?all=false&since=${encodeURIComponent(sinceISO)}`;
      const response = await fetchImpl(url, {
        headers: {
          authorization: `Bearer ${accessToken}`,
          accept: 'application/vnd.github+json',
          'user-agent': 'MailDM',
          'x-github-api-version': '2022-11-28'
        }
      });

      if (!response.ok) {
        let bodyText = '';
        try {
          bodyText = typeof response.text === 'function' ? await response.text() : '';
        } catch {
          // Ignore body read errors
        }
        const error = new Error(`GitHub API returned status ${response.status}: ${bodyText}`);
        error.status = response.status;
        throw error;
      }

      const notifications = await response.json();
      if (!Array.isArray(notifications)) return [];

      return notifications.map((notif) => {
        const repoName = notif.repository?.full_name ?? 'GitHub';
        const type = notif.subject?.type ?? 'Notification';
        const title = notif.subject?.title ?? 'No title';
        const reason = notif.reason ?? 'unread';

        return {
          id: String(notif.id),
          source: 'github',
          from: repoName,
          to: account.username,
          subject: `[GitHub] ${repoName}: ${title}`,
          date: notif.updated_at ?? new Date().toISOString(),
          body: `Type: ${type}\nRepository: ${repoName}\nReason: ${reason}\nTitle: ${title}`
        };
      });
    }
  };
}
