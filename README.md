# @sceneflux/n8n-nodes-sceneflux

Official n8n community node package for [SceneFlux AI](https://sceneflux.ai) (operated by Fabric Intelligence Pty Ltd). Turn scripts into narrated 1080p long-form documentary and educational videos directly from n8n workflows.

- Homepage & ownership verification: <https://sceneflux.ai/integrations/n8n>
- Developer docs: <https://sceneflux.ai/developers>
- Source repository: <https://github.com/sceneflux/n8n-nodes-sceneflux>
- Support: [support@sceneflux.ai](mailto:support@sceneflux.ai)
- Privacy policy: <https://sceneflux.ai/legal/privacy.html>

## Requirements

- Zero runtime dependencies (uses only n8n's HTTP helper and Node's built-in `crypto` module).
- No `process.env` reads and no filesystem (`fs`) access.
- A SceneFlux account with a scoped API key (`sf_...`) created at <https://sceneflux.ai/studio/integrations>.

## Installation

### From n8n UI

1. Go to **Settings → Community nodes → Install**.
2. Enter `@sceneflux/n8n-nodes-sceneflux`.
3. Confirm and wait for installation to finish.

## Credentials

Create a **SceneFlux API** credential:

- **Base URL**: `https://sceneflux.ai` (default; trailing slashes and `/v1` suffixes are stripped automatically).
- **API Key**: Your scoped bearer token (`sf_...`). Recommended scopes:
  - *Read videos and account data* (`videos:read`)
  - *Create and manage videos* (`videos:write`)

Saving the credential runs a live test request against `GET /v1/session`.

## Nodes

### SceneFlux (Action Node)

Mapped directly to SceneFlux's live v1 REST API (`https://sceneflux.ai/v1/*`).

#### Account

- **Get Account & Credits** (`GET /v1/session`): Account metadata, `credits.available`, `credits.held`, scopes, and plan entitlements.
- **Get Credit Lots** (`GET /v1/credits/lots`): Spendable credit lots in consumption order plus any debt.
- **Get Usage** (`GET /v1/usage`): Today's UTC API/MCP video count, credits spent, concurrency, and active key limits.

#### Catalog

- **Get** (`GET /v1/catalog`): Backgrounds, templates, languages, upload rules, and retention window (compact counts by default; toggle full lists under **Options**).
- **List Languages** (`GET /v1/catalog/languages`): Narration languages, accents, and voice tier availability.
- **List Music** (`GET /v1/catalog/music`): Background music tracks with genre, search, sort, and cursor filtering.
- **List Voices** (`GET /v1/catalog/voices`): Voices for a language with accent, gender, age group, use case, tier, search, and sort filters.

#### Video

- **Cancel** (`POST /v1/jobs/{id}/cancel`): Cancel a running video job and release held credits.
- **Create** (`POST /v1/quotes` → `POST /v1/jobs`): Two-step quote-then-start convenience operation. Supports an optional **Max Credits (Safety Cap)** that aborts before holding credits if `creditsMax` exceeds your limit.
- **Create From Quote** (`POST /v1/jobs`): Start generation from an existing quote UUID (valid for 15 minutes).
- **Create Quote** (`POST /v1/quotes`): Estimate credit cost (`creditsMin` to `creditsMax`) without holding credits.
- **Get Download Link** (`GET /v1/jobs/{id}/video?download=1`): Follows the 302 contract with redirects disabled and returns `{ jobId, url, expiresAt }` (presigned MP4 link valid up to 10 minutes; videos remain available for 7 days).
- **Get Status** (`GET /v1/jobs/{id}`): Check status (`queued`, `planning`, `narration`, `alignment`, `sourcing`, `composition`, `rendering`, `succeeded`, `failed`, `cancelled`), `percent`, `stageKey`, `credits`, `creditStatus`, `hasRenderedMedia`, and customer-facing `error`.
- **List** (`GET /v1/jobs`): List video jobs newest first with optional status filter and cursor pagination.

Every write operation requires an `Idempotency-Key` (8–200 characters). Leave **Additional Fields → Idempotency Key** blank to auto-generate a UUIDv4, or pass a deterministic workflow key so retries never double-charge (`Create` appends `-quote` and `-job` automatically).

### SceneFlux Trigger (Webhook Listener)

Listens for signed webhook deliveries sent by SceneFlux. Because webhook endpoints are managed by the account owner in the browser (API keys cannot manage webhooks):

1. Add **SceneFlux Trigger** to your workflow and select the event types you want to receive.
2. Copy the node's Production (or Test) Webhook URL.
3. Open **Studio → Developers → Workflows & Webhooks**, add the endpoint URL, and copy the signing secret (`whsec_...`) shown once.
4. Paste the secret into **Options → Webhook Signing Secret** on the trigger node.

Supported events:

- `export.failed`, `export.succeeded`
- `job.cancelled`, `job.failed`, `job.succeeded`
- `project.deleted`, `project.expiring`, `project.narration_completed`, `project.narration_paused`
- `script.failed`, `script.succeeded`
- `webhook.test`

#### Webhook Signature Verification

When **Webhook Signing Secret** is configured, the trigger verifies the `SceneFlux-Signature` header (`t=<unix_seconds>,v1=<hex_hmac_sha256>`) over `${t}.${rawBody}` using Node's built-in `crypto` module (`timingSafeEqual`), rejecting requests outside the configurable replay tolerance window (default `300` seconds) or without a raw request body with HTTP `401`.

The `SceneFlux-Event-Id` header is attached as `eventId` so downstream nodes can deduplicate retries. SceneFlux retries failed deliveries up to 8 times with exponential backoff (`min(21600, 30 * 2^(attempt-1))` seconds) and a 10-second timeout.

## Error Handling

- **401**: Invalid or revoked API key (links to Studio → Developers).
- **402**: Insufficient credits or restricted account (links to Pricing).
- **403**: Missing API key scope (`videos:read` / `videos:write`).
- **404**: Job, quote, or resource not found.
- **409**: Expired/used quote or `Idempotency-Key` conflict.
- **410**: Video expired after the 7-day retention window.
- **429**: Rate limit (default 120 requests/minute per account), daily credit cap, daily video cap, or concurrency limit, surfacing `Retry-After`.
- All operations honor n8n's **Continue On Fail** setting.

## Example Workflows

1. **Batch Long-Form Video Line**: Google Sheets (topics) → LLM Script → SceneFlux (`Video: Create` with deterministic `Idempotency-Key` and Max Credits cap) → SceneFlux Trigger (`job.succeeded`) → SceneFlux (`Video: Get Download Link`) → Google Drive.
2. **Daily News Video Pipeline**: RSS / News Feed → Summarize & Script → SceneFlux (`Video: Create`) → SceneFlux Trigger (`job.succeeded`) → Upload draft to YouTube.
3. **Multilingual Parallel Render Gateway**: AI Agent / MCP trigger → Split languages → SceneFlux (`Catalog: List Voices` → `Video: Create` in parallel) → SceneFlux Trigger (`job.succeeded` / `job.failed`).

## Development

```bash
npm ci
npm run lint
npm test
npm run build
npx @n8n/scan-community-package .
```

Releases are published exclusively via GitHub Actions (`.github/workflows/publish.yml`) with npm OIDC provenance (`npm publish --provenance --access public`) on bare semver tags (for example `0.1.0`).

## License

MIT — Copyright (c) 2026 Fabric Intelligence Pty Ltd.
