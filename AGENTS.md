# Working in this repository

- `src/api/` handles HTTP validation and response shapes. `src/db/` owns SQL and ticket state transitions.
- `src/worker/` owns queue delivery, retries, and shutdown. `src/classifier/` owns model calls and result validation.
- Create or reset a ticket and write its outbox record in one transaction. Keep inference outside transactions. Guard result writes with both the run ID and attempt number.
- Use the run ID as the BullMQ job ID. Commit the ticket result before returning from the processor.
- Bump `classifierVersion` when changing the model, rubric, prompts, or labels. Keep the API, database constraints, and eval fixtures in sync.
- Run `bun run check` and `bun test` before submitting changes. Use the integration and shutdown suites for lifecycle changes.
