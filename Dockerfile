FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
WORKDIR /app
COPY --chown=node:node package.json package-lock.json ./
COPY deploy/analytics-requirements.txt ./deploy/analytics-requirements.txt
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/analytics \
    && /opt/analytics/bin/pip install --no-cache-dir -r deploy/analytics-requirements.txt \
    && npm ci --omit=dev --ignore-scripts && npm cache clean --force
ENV ANALYTICS_PYTHON=/opt/analytics/bin/python3 OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 MKL_NUM_THREADS=1
ENV ANALYTICS_SEMANTIC_DIR=/opt/siftline-models/minilm-2c4055b
COPY deploy/install-semantic.py ./deploy/install-semantic.py
RUN python3 deploy/install-semantic.py
COPY --from=build --chown=node:node /app/dist ./dist
USER node
CMD ["node", "dist/apps/api/src/server.js"]

FROM caddy:2-alpine AS proxy
COPY deploy/Caddyfile /etc/caddy/Caddyfile
