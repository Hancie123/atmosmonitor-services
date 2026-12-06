# AtmosMonitor API gateway: the single public entry point.
# Routes device traffic to the ingestion service, the API to the backend,
# everything else to the frontend, and never exposes /api/internal/*.
FROM nginxinc/nginx-unprivileged:1.29-alpine

COPY default.conf.template /etc/nginx/templates/default.conf.template
COPY --chmod=0755 15-resolver.envsh /docker-entrypoint.d/15-resolver.envsh

ENV CORE_UPSTREAM=core:8080 \
    INGESTION_UPSTREAM=ingestion:3000 \
    FRONTEND_UPSTREAM=frontend:8080 \
    GATEWAY_TRUSTED_PROXIES=10.0.0.0/8 \
    GATEWAY_RATE_LIMIT=20r/s \
    GATEWAY_RATE_BURST=40

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --retries=3 CMD wget -qO- http://127.0.0.1:8080/gateway/health || exit 1
