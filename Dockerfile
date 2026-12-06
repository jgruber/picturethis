# syntax=docker/dockerfile:1.6

FROM node:22-alpine
WORKDIR /app

# Sibling package. See docker-compose.yml → build.additional_contexts.
# The file:../room-client-node dep in package.json resolves because
# node_modules/room-client-node is an npm-created symlink to this dir.
COPY --from=room-client-node / /app/room-client-node/

WORKDIR /app/picturethis
ENV NODE_ENV=production \
    PORT=3000

COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi

COPY server.js ./
COPY cards.json ./
COPY public ./public

RUN chown -R node:node /app
USER node
EXPOSE 3000
CMD ["node", "server.js"]
