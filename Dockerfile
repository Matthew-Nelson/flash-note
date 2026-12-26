# Stage 1: Install workspace dependencies (web only)
FROM --platform=linux/amd64 node:26-alpine AS deps
WORKDIR /app
RUN npm install -g pnpm@10.28.2
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY web/package.json ./web/
RUN pnpm install --frozen-lockfile

# Stage 2: Build the Next.js app
FROM --platform=linux/amd64 node:26-alpine AS builder
WORKDIR /app
RUN npm install -g pnpm@10.28.2
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/web/node_modules ./web/node_modules
COPY . .
RUN cd web && pnpm build
# Compile migration script to JS so the slim runner image can execute it.
# Uses es2022 module output to preserve import.meta.url; output as .mjs so
# Node.js treats it as ESM regardless of package.json type field.
RUN cd web && npx tsc src/server/db/migrate.ts \
    --module es2022 --moduleResolution node \
    --target es2022 --esModuleInterop true \
    --skipLibCheck true --outDir /tmp/migrate-build \
    --declaration false \
  && cp /tmp/migrate-build/migrate.js src/server/db/migrate.mjs

# Stage 3: Production image
FROM --platform=linux/amd64 node:26-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
# Next.js standalone server binds to localhost by default.
# Cloud Run routes traffic to the container via its proxy, so the
# server must listen on all interfaces.
ENV HOSTNAME=0.0.0.0
RUN addgroup --system --gid 1001 nodejs && adduser --system --uid 1001 nextjs
COPY --from=builder /app/web/.next/standalone ./
COPY --from=builder /app/web/.next/static ./web/.next/static
COPY --from=builder /app/web/public ./web/public
# Migration files for Cloud Run migration job
COPY --from=builder /app/web/src/server/db/migrate.mjs ./web/src/server/db/migrate.mjs
COPY --from=builder /app/web/src/server/db/migrations ./web/src/server/db/migrations
# The standalone output keeps pg under .pnpm, where the server's own links reach
# it but a plain `import 'pg'` from migrate.mjs does not.
RUN ln -s .pnpm/node_modules/pg node_modules/pg
USER nextjs
EXPOSE 3000
ENV NEXT_MANUAL_SIG_HANDLE=true
CMD ["node", "web/server.js"]
