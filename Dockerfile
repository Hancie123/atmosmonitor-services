# syntax=docker/dockerfile:1.7
#
# AtmosMonitor NestJS microservices. One Dockerfile with one image per service:
#
#   docker build --build-arg SERVICE=ingestion -t atmos-ingestion .
#   docker build --build-arg SERVICE=processor -t atmos-processor .
#   docker build --build-arg SERVICE=alerts    -t atmos-alerts    .
#
ARG NODE_VERSION=24

############################
# Stage 1: compile TypeScript
############################
FROM node:${NODE_VERSION}-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

############################
# Stage 2: production dependencies only
############################
FROM node:${NODE_VERSION}-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

############################
# Stage 3: runtime (non-root, no build tooling)
############################
FROM node:${NODE_VERSION}-alpine AS runtime
ARG SERVICE
RUN test -n "$SERVICE" || (echo "Build with --build-arg SERVICE=ingestion|processor|alerts" && exit 1)

LABEL org.opencontainers.image.title="atmos-${SERVICE}" \
      org.opencontainers.image.description="AtmosMonitor ${SERVICE} microservice (NestJS)" \
      org.opencontainers.image.licenses="MIT"

RUN apk add --no-cache ca-certificates tini
# CA bundle for TLS to Amazon RDS. Azure MySQL chains to the public roots in ca-certificates.
ADD --chmod=0644 https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem /etc/ssl/certs/rds-global-bundle.pem

WORKDIR /app
ENV NODE_ENV=production \
    SERVICE=${SERVICE}

COPY --from=deps  --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./

USER node

# Default ports: ingestion 3000, processor 3001, alerts 3002 (override with PORT).
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD node -e "const p=process.env.PORT||({ingestion:3000,processor:3001,alerts:3002})[process.env.SERVICE];fetch('http://127.0.0.1:'+p+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["sh", "-c", "exec node dist/${SERVICE}/main.js"]
