# Production image. Postgres is not part of it: set DATABASE_URL to your own.
#   docker build -t agentpress .
#   docker run --env-file .env -p 8787:8787 -v agentpress_data:/app/data -v agentpress_storages:/app/storages agentpress
# The harness refuses to bind 0.0.0.0, so the start command binds the container's own address
# unless PRESS_HOST names another one. A loopback PRESS_HOST (127.0.0.1 from .env.example) is
# ignored: inside a container it cannot be reached from the host.
FROM node:26-bookworm-slim@sha256:c54438ba7af5c051f986abcbd084d07111a0c442343f3c27941806a4dddcb57c AS build
WORKDIR /app
COPY . .
# Node 25 and later ship without corepack: install the pnpm that package.json pins.
RUN npm install -g "$(node -p "require('./package.json').packageManager")" \
 && pnpm install --frozen-lockfile --prod

FROM node:26-bookworm-slim@sha256:c54438ba7af5c051f986abcbd084d07111a0c442343f3c27941806a4dddcb57c
ENV NODE_ENV=production \
    DSH_HOME=/app \
    PRESS_PORT=8787
WORKDIR /app
COPY --from=build --chown=node:node /app /app
RUN mkdir -p /app/data /app/storages /app/logs && chown node:node /app /app/data /app/storages /app/logs
USER node
VOLUME ["/app/data", "/app/storages"]
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "-e", "const h=process.env.PRESS_HOST,ip=Object.values(require('os').networkInterfaces()).flat().find(i=>i.family==='IPv4'&&!i.internal)?.address;fetch('http://'+(h&&!['127.0.0.1','localhost','::1'].includes(h)?h:ip)+':'+(process.env.PRESS_PORT||8787)+'/press/health').then(r=>process.exit(r.status===200?0:1),()=>process.exit(1))"]
CMD ["sh", "-c", "case \"$PRESS_HOST\" in ''|127.0.0.1|localhost|::1) PRESS_HOST=$(node -p \"Object.values(require('os').networkInterfaces()).flat().find(i=>i.family==='IPv4'&&!i.internal).address\") ;; esac; export PRESS_HOST; exec node_modules/.bin/dsh --profile press"]
