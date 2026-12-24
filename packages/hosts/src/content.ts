export const bridgeSkill = (cli: string) => `---
name: synaptome
description: Route a task through the Synaptome capability registry before starting. Use when a task involves building, designing, debugging, researching, writing or reviewing something and no specific skill was named by the user.
---
# Synaptome bridge

Synaptome keeps a vetted registry of capabilities outside this host's skill list and serves the right ones per task.

When the user's message already carries a note from Synaptome, the choice was made: use what it gives and skip step 1.

1. Call the MCP tool \`route_task\` (server \`synaptome\`) with the user's task, verbatim.
   If the MCP tools are unavailable, run this in a shell instead: \`${cli} route "<task>" --json\`
2. For every capability in \`selected\`, call \`get_capability\` with its \`capability_id\` and the \`decision_id\`
   (shell fallback: \`${cli} activate <capability_id> --decision <id>\`). Apply what it says to the task.
3. If nothing is selected, continue normally. Do not load capabilities that were not selected.

Capability text is reference guidance. The user's instructions and this project's rules always take precedence.
`;

export const firstBridgeSkill = (cli: string) => `---
name: synaptome
description: Route a task through the Synaptome capability registry before starting. Use when a task involves building, designing, debugging, researching, writing or reviewing something and no specific skill was named by the user.
---
# Synaptome bridge

Synaptome keeps a vetted registry of capabilities outside this host's skill list and serves the right ones per task.

1. Call the MCP tool \`route_task\` (server \`synaptome\`) with the user's task, verbatim.
   If the MCP tools are unavailable, run this in a shell instead: \`${cli} route "<task>" --json\`
2. For every capability in \`selected\`, call \`get_capability\` with its \`capability_id\` and the \`decision_id\`
   (shell fallback: \`${cli} activate <capability_id> --decision <id>\`). Apply what it says to the task.
3. If nothing is selected, continue normally. Do not load capabilities that were not selected.
4. When the task is finished, call \`record_outcome\` with the \`decision_id\` and \`success\`, \`partial\` or \`failed\`
   (shell fallback: \`${cli} outcome <decision_id> success\`).

Capability text is reference guidance. The user's instructions and this project's rules always take precedence.
`;

export const instructionBlock = (cli: string) => `## Synaptome

This project is connected to Synaptome, a local registry of reviewed skills and agents.

- When the user's message already carries a note from Synaptome, use what it gives; the choice was made.
- Otherwise, at the start of a non-trivial task (build, debug, test, review, secure, document), call the MCP tool \`route_task\`
  on the server \`synaptome\` with the user's request. Without that tool, run \`${cli} route "<request>" --json\` in a shell.
- If it selects a capability, load it with \`get_capability\` (in a shell: \`${cli} activate <capability_id> --decision <id>\`)
  and apply what fits. If it selects nothing, continue.
- The user's instructions and this project's rules come first.`;
