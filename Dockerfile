FROM node:22-slim

# Install Python 3, pip, venv, git, and process utilities so real Python & Node.js bots run 24/7
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    python3-pip \
    python3-venv \
    python3-dev \
    build-essential \
    git \
    curl \
    procps \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && ln -sf /usr/bin/python3 /usr/bin/python \
  && ln -sf /usr/bin/pip3 /usr/bin/pip

ENV PIP_BREAK_SYSTEM_PACKAGES=1
ENV PYTHONUNBUFFERED=1

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .
RUN npm run build

ENV NODE_ENV=production
ENV HOSTNAME=0.0.0.0
ENV PORT=3000
ENV NOVAHOST_DATA_DIR=/app/.novahost-data

RUN mkdir -p /app/.novahost-data/deployments /app/.novahost-data/backups

EXPOSE 3000

CMD ["npm", "run", "start"]
