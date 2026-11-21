FROM node:24-bookworm-slim
WORKDIR /app
COPY --chown=node:node server.js ai-studio.js codex-writer.js article-state.js draft-delivery.js draft-sync.js follow-template.js github-trending.js hotspots.js markdown-source.js studio-auth.js studio-export.js ./
COPY --chown=node:node public ./public
COPY --chown=node:node scripts/backup.js ./scripts/backup.js
RUN mkdir /state && chown node:node /state
USER node
ENV PORT=8787 RING0_DATA_DIR=/state
EXPOSE 8787
CMD ["node","server.js"]
