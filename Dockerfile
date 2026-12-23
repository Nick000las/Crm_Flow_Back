# API, workers e migrate do Flow CRM. Uso: deploy/compose.prod.yaml.
FROM node:22-bookworm-slim AS base
# O Prisma precisa do OpenSSL; os certificados são para Meta, Google, IA e S3.
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
ENV TZ=UTC
WORKDIR /app

FROM base AS dependencias
RUN npm install --global pnpm@11.8.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY prisma/schema.prisma prisma/schema.prisma

# Com o CLI do Prisma: só o serviço de migrate usa.
FROM dependencias AS migrate
RUN pnpm install --frozen-lockfile && pnpm db:generate
COPY prisma prisma
USER node
CMD ["node_modules/.bin/prisma", "migrate", "deploy"]

FROM dependencias AS producao
# O pós-instalação do @prisma/client gera o cliente; confere que veio com os modelos.
RUN pnpm install --frozen-lockfile --prod \
  && node -e "if (!require('@prisma/client').Prisma.ModelName?.Tenant) process.exit(1)"

FROM base AS app
ENV NODE_ENV=production
COPY --from=producao /app/node_modules node_modules
COPY package.json ./
COPY src src
COPY scripts scripts
USER node
EXPOSE 3000
CMD ["node", "src/api/server.js"]
