FROM node:24-slim
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev
COPY src ./src
RUN mkdir -p dados
ENV NODE_ENV=production
EXPOSE 3001
CMD ["node", "src/servidor.js"]
