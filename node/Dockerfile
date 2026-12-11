FROM node:22-alpine

WORKDIR /opt/beehive

COPY scripts/verify-export.mjs scripts/verify-export.mjs
COPY node/beehive-node.mjs node/beehive-node.mjs

ENV BEEHIVE_DATA=/var/lib/beehive
ENV BEEHIVE_PORT=8080
ENV NODE_ENV=production

RUN mkdir -p /var/lib/beehive && chown node:node /var/lib/beehive
USER node

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:8080/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "node/beehive-node.mjs", "serve"]
