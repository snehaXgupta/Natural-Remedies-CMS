# API image. Build from the repository root: docker build -f server/Dockerfile server
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
# Private attachment storage (and optional file-driver outbox) owned by the app user.
RUN mkdir -p /app/storage /app/mail-outbox && chown node:node /app/storage /app/mail-outbox
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 CMD wget -q -O /dev/null http://127.0.0.1:4000/api/health/ready || exit 1
CMD ["node", "src/server.js"]
