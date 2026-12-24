# Imagen de los E2E. La versión debe ser la misma que @playwright/test en package.json.
FROM mcr.microsoft.com/playwright:v1.66.1-noble
WORKDIR /e2e
COPY package.json ./
RUN npm install --no-audit --no-fund
COPY . .
CMD ["npx", "playwright", "test"]
