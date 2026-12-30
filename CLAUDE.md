# Waypoint

Specification: `docs/specs.md`. Plan and technical choices: `docs/plan.md`.

## Databases in use must keep working

Waypoint is used on real projects. A change must not stop an existing database from opening, or change what its records mean.

- Migrations in `server/adapters/sqlite.ts` are append only.
- Records are JSON documents. Missing settings get defaults when read; nothing else does. A new field on a stored record is optional and handled when absent, or comes with a migration that fills it in.
- Renaming or removing a field, or a value such as a status or effect type, needs a migration.
- Never edit a file in `test/fixtures/`. After a release that changes what is stored, add a fixture written by that release.
- If a change cannot keep old data working, stop and say so before making it, with a migration plan.
