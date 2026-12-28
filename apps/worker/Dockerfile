FROM node:24-slim

RUN corepack enable && corepack prepare pnpm@10.28.1 --activate
WORKDIR /app

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY packages/shared/package.json packages/shared/
COPY apps/worker/package.json apps/worker/
RUN pnpm install --frozen-lockfile --filter @vbuddy/worker...

COPY packages/shared packages/shared
COPY apps/worker apps/worker
RUN pnpm --filter @vbuddy/shared build && pnpm --filter @vbuddy/worker build

ENV NODE_ENV=production
CMD ["node", "apps/worker/dist/index.js"]
