# One image for the fulfilment Worker, the console API and the tests, so they share the same
# dependencies and Workflow code. Build context is the repo root.
FROM node:24.22.3-bookworm-slim AS deps
# The Worker's native connection (Rust core) verifies Temporal's TLS certificate against the system
# trust store, which the slim image does not ship.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY fulfilment/package.json fulfilment/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY fulfilment/tsconfig.json fulfilment/vitest.config.ts ./
COPY fulfilment/src ./src

FROM deps AS test
CMD ["sh", "-c", "node_modules/.bin/tsc --noEmit && node_modules/.bin/vitest run"]

# The last stage is the runtime image. It runs the Worker; the console API runs from the same image
# with the command node_modules/.bin/tsx src/api.ts.
FROM deps AS app
USER node
CMD ["node_modules/.bin/tsx", "src/worker.ts"]
