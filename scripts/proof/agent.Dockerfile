FROM node:24@sha256:94e2ee3f505eff24c7ce2b866a6df9285f9652c42c9beefd1070ec3effc13e1f
ARG AGENT
RUN apt-get update && apt-get install -y --no-install-recommends ripgrep && rm -rf /var/lib/apt/lists/* && rg --version
RUN npm install -g --no-fund --no-audit --allow-scripts="${AGENT%@*}" "$AGENT" && npm cache clean --force
RUN npm install --prefix /ready/opencode --ignore-scripts --no-fund --no-audit "@opencode-ai/plugin@${AGENT##*@}" && npm cache clean --force
WORKDIR /work
