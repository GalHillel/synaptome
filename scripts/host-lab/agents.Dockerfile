FROM node:24@sha256:94e2ee3f505eff24c7ce2b866a6df9285f9652c42c9beefd1070ec3effc13e1f
RUN npm install -g --no-fund --no-audit --allow-scripts=opencode-ai,@kilocode/cli opencode-ai@1.19.6 @kilocode/cli@7.11.3 @openai/codex@0.180.0 @qwen-code/qwen-code@0.31.0 @google/gemini-cli@0.74.1 \
  && npm install -g --prefix /opt/v2 --no-fund --no-audit --allow-scripts=@opencode/cli @opencode/cli@2.6.7 \
  && npm cache clean --force
RUN npm install --prefix /ready/opencode --ignore-scripts --no-fund --no-audit @opencode-ai/plugin@1.19.6 \
  && npm install --prefix /ready/kilo --ignore-scripts --no-fund --no-audit @kilocode/plugin@7.11.3 \
  && npm install --prefix /ready/screen --ignore-scripts --no-fund --no-audit @xterm/headless@6.0.0 \
  && npm cache clean --force
RUN npm install -g --no-fund --no-audit --allow-scripts=cline,@moonshot-ai/kimi-code cline@3.0.77 @earendil-works/pi-coding-agent@1.11.0 @moonshot-ai/kimi-code@2.11.0 \
  && npm cache clean --force
