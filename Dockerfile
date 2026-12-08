# syntax=docker/dockerfile:1
# The bot's image (ADR 0013). Node runs src/ as TypeScript, so there is no build step.

FROM node:26.13.1-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5 AS deps
WORKDIR /app
RUN npm install --global --no-fund --no-audit pnpm@12.23.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --prod --frozen-lockfile --ignore-scripts

FROM node:26.13.1-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY db ./db
COPY src ./src
USER node
# main.ts writes /tmp/arbiter-ready once ingress is on and removes it when ingress turns off (D37).
HEALTHCHECK --interval=5s --timeout=3s --start-period=120s --retries=3 \
  CMD ["test", "-f", "/tmp/arbiter-ready"]
STOPSIGNAL SIGTERM
CMD ["node", "src/main.ts"]
