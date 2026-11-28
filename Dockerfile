# Node 20 left support in April 2026; Next 16 runs on 22.
FROM node:22-alpine AS base
RUN apk add --no-cache openssl

# ─── deps stage ────────────────────────────────────────────
FROM base AS deps
RUN apk add --no-cache libc6-compat
WORKDIR /app
COPY package.json package-lock.json* ./
# Resolved exactly as CI resolves it.
RUN npm ci

# ─── builder stage ─────────────────────────────────────────
FROM base AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npx prisma generate
RUN npm run build

# ─── toolbox stage ─────────────────────────────────────────
# Carries the Prisma CLI and the seed script. Compose runs this once, before
# the app starts, so a deployment never needs a manual migrate step.
FROM base AS toolbox
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules
COPY package.json tsconfig.json ./
COPY prisma ./prisma
COPY lib ./lib
# The job runner ships in this image too — see the `jobs` service.
COPY scripts ./scripts
COPY docker-entrypoint.sh ./
RUN npx prisma generate
# COPY keeps the host's file modes; a file that is owner-only on the build
# machine would be unreadable to `node` below.
RUN chmod +x docker-entrypoint.sh && chmod -R a+rX lib prisma scripts
# The migrate step and the long-running jobs sidecar need no root; node:alpine
# ships this user.
USER node
CMD ["./docker-entrypoint.sh"]

# ─── runner stage ──────────────────────────────────────────
FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production

RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 nextjs

COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder /app/prisma ./prisma

USER nextjs
EXPOSE 3000
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

CMD ["node", "server.js"]
