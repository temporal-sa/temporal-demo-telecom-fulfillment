# The fulfilment console: the React app built with Vite, served by nginx, which proxies /api to the
# console API. Build context is the repo root.
FROM node:24.22.3-bookworm-slim AS build
WORKDIR /console
COPY console/package.json console/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY console/ ./
RUN npm run build

FROM nginxinc/nginx-unprivileged:1.30.6-alpine
# The image renders templates/*.template into conf.d at start, filling in ${API_URL}.
ENV API_URL=http://api:8080
COPY docker/console.nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /console/dist /usr/share/nginx/html
EXPOSE 8080
