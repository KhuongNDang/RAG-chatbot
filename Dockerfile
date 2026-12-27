# The public version of the chatbot. The rulebook, the search model and the index are fetched and built
# into the image, so the server only has to load them.
FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY sources.json ./
COPY src ./src
RUN npm run fetch-documents && npm run ingest
COPY public ./public

USER node
ENV NODE_ENV=production PUBLIC=true
# These and the Node limits below keep the app under 512 MB. Without them it needs over 600 MB.
ENV MALLOC_ARENA_MAX=1 MALLOC_TRIM_THRESHOLD_=100000 MALLOC_MMAP_THRESHOLD_=65536
CMD ["node", "--max-old-space-size=220", "--max-semi-space-size=1", "src/server.ts"]
