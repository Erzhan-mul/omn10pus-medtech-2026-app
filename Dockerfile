# Single-instance Node 24 LTS gateway for Omn10pus MyDoc API v1.1.0 live-read pilot.
# Zero npm runtime dependencies; runs as non-root user. Do NOT autoscale above 1 replica.
FROM node:24-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=18874 \
    MYDOC_ALLOWED_BRANCH_IDS=2,19 \
    MYDOC_ALLOW_PUBLIC_TEST_CATALOG=1 \
    OMN10PUS_SYNC_STATE_PATH=/tmp/omn10pus-sync-state.json

COPY package.json ./
COPY backend/ ./backend/

USER node
EXPOSE 18874

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||18874)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "backend/mydoc-live-read-cli.mjs", "--live-read", "--public-test-catalog"]
