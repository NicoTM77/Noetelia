# Changelog — Noetelia contract artifacts (`spec/`)

Contract changes are recorded here (D-059). The layout is created; no contracts have been published yet.

## Unreleased

- Directory layout per `spec/README.md` (D-059).
- REST wire conventions (BR-19, REST part; spec card v0.1-5), pending owner approval: error body and
  code registry shared with the MCP categories, `ETag`/`If-Match`, `Idempotency-Key`, cursor
  pagination, request limits, authentication-error behaviour, versioning/deprecation policy,
  OpenAPI 3.1.2 dialect and the v0.1.0–v0.2.0 operation/scope matrix. Adds `schemas/rest/`,
  `openapi/rest-conventions.json`, `openapi/scope-matrix.json` and `vectors/rest/`.
  Includes rule R7 (agent principals are not offered operations that carry the D-051/D-055 write
  safeguards until their REST wire form exists: every delete, content updates, `section.create`,
  `claim.create`, `revision.revert`) and the binary media exception (`media.upload`/`media.read`).
  Not breaking: no contract has been released yet and v1 is not frozen before v0.5.0 (D-068).
