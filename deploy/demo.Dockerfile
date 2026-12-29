# Public demo: web server, worker and a small PostgreSQL in one container, for hosts with one free service.
# All data is lost whenever the container restarts. For real use take the Dockerfile in the main folder.
FROM node:24-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && rm -rf .next/cache && npm prune --omit=dev --no-audit --no-fund

FROM node:24-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends postgresql-common \
  && echo 'create_main_cluster = false' >> /etc/postgresql-common/createcluster.conf \
  && apt-get install -y --no-install-recommends postgresql \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /demo && chown node:node /demo
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 DEMO_MODE=true \
  DATABASE_URL=postgres://node@/postgres?host=/demo DATABASE_POOL_MAX=5 WORKER_CONCURRENCY=2
COPY --from=build /app/package.json /app/next.config.ts ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/drizzle ./drizzle
COPY --from=build /app/scripts/start-all.mjs ./scripts/
COPY --from=build /app/deploy/start-demo.sh ./deploy/
COPY --from=build --chown=node:node /app/.next ./.next
USER node
EXPOSE 3000
CMD ["sh", "deploy/start-demo.sh"]
