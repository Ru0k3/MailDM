// The Discord install link is built only from a public application ID.
// Set VITE_DISCORD_APPLICATION_ID at build time to publish the link.
// Without it the UI must show an honest "not set up yet" state, never a dead link.
const rawId = (
  import.meta.env.VITE_DISCORD_APPLICATION_ID as string | undefined
)?.trim();

export const discordInstallUrl: string | null =
  rawId && /^\d{17,20}$/.test(rawId)
    ? `https://discord.com/oauth2/authorize?client_id=${rawId}&scope=bot%20applications.commands&permissions=0`
    : null;
