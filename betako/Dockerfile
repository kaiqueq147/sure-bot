FROM node:22-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production
ENV BETA_UI_HOST=0.0.0.0

COPY betako/package.json ./
RUN npm install --omit=dev --no-audit --no-fund

COPY betako . 
RUN mkdir -p /app/data

EXPOSE 8787
VOLUME ["/app/data"]
CMD ["node", "server.mjs"]
