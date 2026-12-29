# Changelog

All notable changes to `@sceneflux/n8n-nodes-sceneflux` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.1] - 2026-12-29

### Changed

- Validate npm OIDC Trusted Publisher automated release flow via GitHub Actions (`.github/workflows/publish.yml`) with SLSA provenance.
- Validate package version against semver format in unit tests instead of pinning `0.1.0`.

## [0.1.0] - 2026-12-22

### Added

- `SceneFlux API` credential (`sceneFluxApi`) using `Authorization: Bearer <apiKey>` against `https://sceneflux.ai` (with live `GET /v1/session` connection test).
- `SceneFlux` action node aligned with the live SceneFlux v1 REST API:
  - **Account**: `Get Account & Credits` (`GET /v1/session`), `Get Credit Lots` (`GET /v1/credits/lots`), and `Get Usage` (`GET /v1/usage`).
  - **Catalog**: `Get` (`GET /v1/catalog`), `List Languages` (`GET /v1/catalog/languages`), `List Music` (`GET /v1/catalog/music`), and `List Voices` (`GET /v1/catalog/voices`).
  - **Video**: `Cancel` (`POST /v1/jobs/{id}/cancel`), `Create` (two-step `POST /v1/quotes` then `POST /v1/jobs` with optional `maxCredits` guard), `Create from Quote` (`POST /v1/jobs`), `Create Quote` (`POST /v1/quotes`), `Get Download Link` (`GET /v1/jobs/{id}/video?download=1` with `followRedirects: false`), `Get Status` (`GET /v1/jobs/{id}`), and `List` (`GET /v1/jobs`).
- Automatic `Idempotency-Key` generation via `crypto.randomUUID()` when omitted on write operations, plus deterministic user-supplied key support.
- Friendly error handling for HTTP `401`, `402`, `403`, `404`, `409`, `410`, and `429` (surfacing `Retry-After`) with `continueOnFail()` support.
- `SceneFlux Trigger` webhook node supporting all SceneFlux webhook event types (`job.*`, `export.*`, `project.*`, `script.*`, and `webhook.test`), raw-body HMAC-SHA256 verification of `SceneFlux-Signature`, replay-window enforcement (default 300s), and constant-time comparison using Node built-in `crypto`.
- Unit test suite covering signature verification, request URL normalization, error formatting, quote-to-job execution, download link extraction, and `continueOnFail()`.
- GitHub Actions publishing workflow (`.github/workflows/publish.yml`) with npm OIDC provenance (`--provenance --access public`).
