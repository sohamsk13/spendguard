FROM node:22-slim
WORKDIR /srv
COPY package*.json ./
RUN npm ci --include=dev
COPY . .
RUN npm run build && npm prune --omit=dev
ENV PORT=4000
CMD ["node", "dist/main.js"]
