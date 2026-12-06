# AtmosMonitor — Microservices

NestJS services that take the device-traffic path out of the Laravel backend, plus the nginx API gateway that fronts the whole system.

| Repository | Purpose |
|---|---|
| [atmosmonitor-frontend](https://github.com/Hancie123/atmosmonitor-frontend) | React SPA (public site and admin panel) |
| [atmosmonitor](https://github.com/Hancie123/atmosmonitor) | Laravel backend ("core"): JSON API, admin auth, devices, AQI sync |
| **atmosmonitor-services** (this) | `gateway`, `ingestion`, `processor`, `alerts` |
| [atmosmonitor-infra](https://github.com/Hancie123/atmosmonitor-infra) | Kubernetes manifests for Azure Kubernetes Service (AKS), deploy workflow, full-stack Docker Compose, k6 load tests |
| [atmosmonitor-firmware](https://github.com/Hancie123/atmosmonitor-firmware) | ESP32 sensor-node firmware |

## Architecture

```
                 ┌──────────────────────── gateway (nginx) ────────────────────────┐
  Browser ──────▶│ /api/v1/telemetry, /api/v1/device   → ingestion                 │
  ESP32 ────────▶│ /api/internal/*                     → 404 (never public)        │
                 │ /api/*, /sanctum/*, /up, /health    → core (Laravel)            │
                 │ everything else                     → frontend (React SPA)      │
                 └──────────┬──────────────────────────────────────────────────────┘
                            │
             ┌──────────────▼───────────┐  token lookup (cached,   ┌────────────────┐
             │ ingestion                │──── circuit breaker) ───▶│ core (Laravel) │──▶ MySQL
             │ validate, rate-limit,    │                          └───────▲────────┘
             │ enqueue, 202 Accepted    │                                  │ persist
             └──────────────┬───────────┘                                  │
                            ▼ telemetry.received / device.heartbeat        │
                   [ telemetry queue + DLQ ] ──▶ processor ────────────────┘
                                                    │ aqi.threshold_exceeded
                                                    ▼
                                         [ alerts queue + DLQ ] ──▶ alerts ──▶ MySQL (alerts)
                                                                      └──▶ webhook
```

| Service | Owns | Scales on |
|---|---|---|
| `gateway` | Routing, per-IP rate limit for devices, correlation IDs | HTTP |
| `ingestion` | Nothing (a stateless edge) | Requests |
| `processor` | Nothing (a queue worker) | Queue length (KEDA on AKS) |
| `alerts` | Alert history (`alerts` database) | HTTP |

## Patterns

| Pattern | Where |
|---|---|
| API gateway | [gateway/default.conf.template](gateway/default.conf.template) |
| Queue-based load levelling | [ingestion/telemetry.controller.ts](src/ingestion/telemetry.controller.ts) → [processor/telemetry.consumer.ts](src/processor/telemetry.consumer.ts) |
| Ports and adapters (cloud portability) | One `MessageBroker` interface with RabbitMQ, Azure Service Bus, Amazon SQS and in-memory drivers ([src/messaging](src/messaging)), selected by `BROKER_DRIVER` |
| At-least-once delivery, idempotent consumers | Core upserts on `(device_id, recorded_at)`; alerts uses `INSERT IGNORE` on `(device_uuid, recorded_at)` |
| Retry with backoff and a dead-letter queue | `PermanentFailure` goes to the DLQ immediately. Other errors use exponential backoff, then the DLQ after `BROKER_MAX_DELIVERIES` |
| Circuit breaker, cache and stale-if-error | [device-authenticator.ts](src/ingestion/device-authenticator.ts) |
| Versioned message contracts | [messaging/contracts.ts](src/messaging/contracts.ts) |
| Correlation IDs | `X-Request-ID`: gateway → ingestion → message envelope → processor → core / alerts |
| Health probes | `/health` (liveness) and `/health/ready` (dependencies) |

## Configuration

| Variable | Used by | Notes |
|---|---|---|
| `BROKER_DRIVER` | all | `rabbitmq`, `servicebus`, `sqs` or `memory` |
| `RABBITMQ_URL` | all | Used when `BROKER_DRIVER=rabbitmq` |
| `SERVICEBUS_NAMESPACE` / `SERVICEBUS_CONNECTION_STRING` | all | Namespace uses managed identity (preferred) |
| `AWS_REGION`, `SQS_ENDPOINT` | all | SQS queue URLs are resolved by name |
| `QUEUE_TELEMETRY`, `QUEUE_ALERTS` | all | Default `telemetry`, `alerts` |
| `CORE_URL`, `ATMOS_INTERNAL_TOKEN` | ingestion, processor | Backend internal API and its shared bearer token |
| `DEVICE_RATE_LIMIT` | ingestion | Requests per minute per device |
| `PROCESSOR_CONCURRENCY`, `ALERT_AQI_THRESHOLD` | processor | |
| `ALERTS_DB_*`, `ALERT_COOLDOWN_MINUTES`, `ALERT_WEBHOOK_URL` | alerts | |
| `CORE_UPSTREAM`, `INGESTION_UPSTREAM`, `FRONTEND_UPSTREAM` | gateway | `host:port` of each upstream |
| `GATEWAY_RATE_LIMIT`, `GATEWAY_RATE_BURST` | gateway | Device API limit per client IP |
| `GATEWAY_TRUSTED_PROXIES` | gateway | CIDR whose `X-Forwarded-For` is trusted for the client IP (default `10.0.0.0/8`, the AKS pod network) |

## Develop and test

```bash
npm ci
npm run typecheck
npm test            # Vitest: unit tests and an ingestion HTTP e2e test (in-memory broker)
npm run build
```

To run the full stack (backend, frontend, services, RabbitMQ, MySQL), use the Docker Compose file in **atmosmonitor-infra**.

## Images

One multi-stage Dockerfile builds one image per service:

```bash
docker build --build-arg SERVICE=ingestion -t atmos-ingestion .
docker build --build-arg SERVICE=processor -t atmos-processor .
docker build --build-arg SERVICE=alerts    -t atmos-alerts    .
docker build -t atmos-gateway gateway
```

CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) type-checks, tests and builds every push. On `main` and tags it publishes `ghcr.io/<owner>/atmos-{gateway,ingestion,processor,alerts}`.
