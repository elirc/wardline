# One image runs migrations, the seed, the API, the worker and the mock partners. The two web
# apps share a second, much smaller image definition.
FROM node:22-bookworm-slim AS build
WORKDIR /app
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH COREPACK_ENABLE_DOWNLOAD_PROMPT=0 CI=true
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/* && corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch
COPY . .
RUN pnpm install --offline --frozen-lockfile && pnpm build \
  && mkdir -p /data/files && chown -R node:node /data

FROM build AS app
ENV NODE_ENV=production
USER node
CMD ["node", "--enable-source-maps", "apps/api/dist/main.js"]

FROM nginx:1.29-alpine AS staff-web
COPY docker/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/staff-web/dist /usr/share/nginx/html

FROM nginx:1.29-alpine AS portal-web
COPY docker/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/portal-web/dist /usr/share/nginx/html
