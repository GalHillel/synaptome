# Skill Forge

A task that nothing fits becomes a gap. The Skill Forge turns a gap into a skill and approves it only on recorded evidence.

```
gap -> draft -> checked -> evaluated -> promoted | rejected | held -> revised -> draft
```

| Step | Command | What happens |
|---|---|---|
| Open | `synaptome forge new "<gap>" --name <name>` | writes `BRIEF.md` with the gap, the tasks that hit it and what already exists |
| Write | `synaptome forge author <id>` | a model you chose writes `SKILL.md` and training cases; you can also write them yourself |
| Check | `synaptome forge check <id>` | structure, the same security audit as for a download, and activation tests through the real router |
| Hold out | `synaptome forge heldout <id>` | a separate model run, which never sees the skill, writes other cases |
| Evaluate | `synaptome forge eval <id>` | answers the same cases with and without the skill and grades them by fixed rules |
| Decide | `synaptome forge decide <id>` | applies the rules below |
| Change | `synaptome forge revise <id> --reason "<reason>"` | reopens it; the skill leaves routing until it passes again. Reopening a skill that was blocked, deprecated or rejected in the registry is for the owner |
| Go back | `synaptome forge rollback <id>` | returns to the version that was promoted before, or, after an unfinished or rejected revision, to the last promoted one; text that was never promoted is kept in `evals/replaced/` |
| Retire | `synaptome forge deprecate <id>` | takes it out of routing and keeps its record |

## Rules

The numbers are `FORGE_RULES` in `packages/forge/src/index.ts`.

**Rejected** when one of these holds:
- the audit found something critical;
- fewer than 80% of the prompts that should activate it do, or any other prompt activates it;
- fewer than 70% of the held-out cases pass with it;
- it is not better than the same model without it;
- it passes its training cases by over 25 points more than the held-out ones;
- it is over 5 points worse than the version promoted before.

**Held** when a part of the evidence is missing: structure, audit, activation, evaluation, or five held-out cases written by
someone other than the run that wrote the skill.

**Promoted** otherwise. It then passes the same gate as a downloaded capability ([INSTALLATION_POLICIES.md](INSTALLATION_POLICIES.md)).

## Who answers the cases

- `synaptome forge eval` uses a provider you chose with `synaptome providers select`.
- `synaptome forge export-evals <id> <folder>` writes the prompts, and `forge eval <id> --from <folder>` grades answers that
  were produced elsewhere. Such results are marked as imported.
  The folder is tied to the text of the skill and its cases at that moment: answers for another version are refused.

## Limits

- Few cases show a direction, not a proof. Every decision states how many there were.
- The grading looks for required and forbidden text. It does not judge style.
- Conversations are not stored, and a failed task does not start the Forge by itself.
