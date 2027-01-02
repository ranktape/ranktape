FROM --platform=$BUILDPLATFORM oven/bun:1.4 AS build
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/server/package.json apps/server/
COPY apps/dashboard/package.json apps/dashboard/
COPY packages/shared/package.json packages/shared/
COPY packages/tracker/package.json packages/tracker/
COPY packages/engine/package.json packages/engine/
COPY packages/report/package.json packages/report/
COPY packages/cli/package.json packages/cli/
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build
# What a running server needs (it bundles the script for your pages itself), without the tools that built the rest.
RUN rm -rf node_modules apps/*/node_modules packages/*/node_modules \
  && bun install --production --frozen-lockfile --filter @ranktape/server --filter @ranktape/tracker

FROM oven/bun:1.4-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3300 DATA_DIR=/data
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages ./packages
COPY --from=build /app/apps/server ./apps/server
COPY --from=build /app/apps/dashboard/dist ./apps/dashboard/dist
COPY --from=build /app/plugins ./plugins
COPY --from=build /app/scripts ./scripts
RUN mkdir -p /data && chown bun:bun /data
USER bun
EXPOSE 3300
HEALTHCHECK --interval=30s --timeout=5s --start-period=90s \
  CMD bun -e "fetch('http://127.0.0.1:3300/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["bun", "--smol", "apps/server/src/index.ts"]
