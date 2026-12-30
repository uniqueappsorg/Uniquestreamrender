FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
 && npm ci --omit=dev && apt-get purge -y python3 make g++ && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*
COPY server.js ./
COPY claimGuard.js claims.js payment.js funding.js monitor.js usage.js updates.js fairQuota.js ./
COPY admin ./admin
ENV PORT=8080 DB_PATH=/data/talk.db
VOLUME /data
EXPOSE 8080
CMD ["node", "server.js"]
