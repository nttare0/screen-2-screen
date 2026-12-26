FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY server.mjs ./
USER node
EXPOSE 8081
CMD ["node", "server.mjs"]
