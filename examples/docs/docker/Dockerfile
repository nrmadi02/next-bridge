FROM node:22-bookworm AS build
COPY --from=golang:1.27.5-bookworm /usr/local/go /usr/local/go
ENV PATH="/usr/local/go/bin:$PATH"
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
# The Go modules of the app and of next-bridge stay in the cache until these files change.
COPY go.mod go.sum ./
RUN go mod download && go -C node_modules/next-go-bridge/go-scanner mod download
COPY . .
RUN npm run build

FROM node:22-bookworm-slim
WORKDIR /app
# Docker sets HOSTNAME to the ID of the container. The app would then not listen on 127.0.0.1.
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
USER node
EXPOSE 3000
CMD ["node", "server.js"]
