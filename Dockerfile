# MailDM production image.
#
# Shape of the app (package.json "build" / "start"):
#   vite build            -> dist/public   (static client)
#   esbuild --packages=external -> dist/index.js  (server bundle)
# Because esbuild leaves packages external, node_modules MUST ship in the
# runtime image; a "dist only" image crashes on the first import.
#
# node_modules is copied whole (not pruned to production deps) on purpose:
# drizzle-kit is a devDependency, and the release/migrate step
# (Railway pre-deploy, Render pre-deploy, Fly release_command, compose
# "migrate" service) runs `drizzle-kit migrate` inside this same image.
# Prune only once migrations run through a runtime dependency instead.
#
# Node 24 + pnpm 10.4.1 are pinned (.nvmrc, package.json "packageManager").

# ---------- deps: install once, cached unless manifests change ----------
FROM node:24-slim AS deps
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

# ---------- build: vite client + esbuild server bundle ----------
FROM deps AS build
ARG VITE_DISCORD_APPLICATION_ID
ENV VITE_DISCORD_APPLICATION_ID=$VITE_DISCORD_APPLICATION_ID
COPY . .
RUN pnpm build

# ---------- runtime: non-root, exec-form CMD so SIGTERM reaches node ----------
FROM node:24-slim AS runtime
ENV NODE_ENV=production \
    PORT=3000
WORKDIR /app

# Full node_modules (see header), the built output, and everything the
# migrate step needs: drizzle/ migrations + drizzle.config.ts.
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/drizzle ./drizzle
COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/drizzle.config.ts ./drizzle.config.ts

USER node
EXPOSE 3000
STOPSIGNAL SIGTERM

# /healthz must be a real route registered before the SPA fallback;
# without it the fallback returns index.html with 200 for any path and
# this check would pass on a broken server. See docs/DEPLOY.md.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# Exec form: node is PID 1 and receives SIGTERM directly on deploy/stop.
CMD ["node", "dist/index.js"]
