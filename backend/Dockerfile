FROM node:26-bookworm-slim AS build
RUN apt-get update && apt-get install -y openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json ./
COPY backend/package.json backend/package.json
COPY frontend/package.json frontend/package.json
RUN npm ci --workspace backend --include-workspace-root
COPY backend backend
RUN npm run generate -w backend && npm run build -w backend
RUN mkdir -p /app/backend/uploads && chown -R node:node /app/backend/uploads
WORKDIR /app/backend
USER node
EXPOSE 4000
CMD ["node", "dist/src/server.js"]
