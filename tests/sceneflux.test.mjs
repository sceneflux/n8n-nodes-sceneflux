import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const { SceneFluxApi } = require('../dist/credentials/SceneFluxApi.credentials.js');
const { SceneFlux } = require('../dist/nodes/SceneFlux/SceneFlux.node.js');
const { SceneFluxTrigger } = require('../dist/nodes/SceneFluxTrigger/SceneFluxTrigger.node.js');
const {
	buildScriptQuoteBody,
	cleanQuery,
	formatApiError,
	linkExpiryFromPresignedUrl,
	normalizeBaseUrl,
	resolveIdempotencyKey,
} = require('../dist/nodes/SceneFlux/helpers.js');
const { verifySceneFluxSignature } = require('../dist/nodes/SceneFluxTrigger/signature.js');

function sign(secret, body, timestamp) {
	const digest = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
	return `t=${timestamp},v1=${digest}`;
}

function walkFiles(dir) {
	const files = [];
	for (const name of readdirSync(dir)) {
		const full = join(dir, name);
		if (statSync(full).isDirectory()) {
			files.push(...walkFiles(full));
		} else {
			files.push(full);
		}
	}
	return files;
}

function checkAlphabeticalOptions(properties, path, violations) {
	for (const prop of properties ?? []) {
		if (Array.isArray(prop.options) && prop.options.length > 0) {
			const hasNamedValues = prop.options.every(
				(opt) => typeof opt === 'object' && opt !== null && 'name' in opt && !('values' in opt),
			);
			if (hasNamedValues) {
				const names = prop.options.map((opt) => opt.name);
				const sorted = [...names].sort((a, b) =>
					a.toLowerCase().localeCompare(b.toLowerCase(), 'en'),
				);
				if (JSON.stringify(names) !== JSON.stringify(sorted)) {
					violations.push(`${path}.${prop.name}: got ${JSON.stringify(names)}, expected ${JSON.stringify(sorted)}`);
				}
			} else {
				for (const nested of prop.options) {
					if (nested && Array.isArray(nested.values)) {
						checkAlphabeticalOptions(nested.values, `${path}.${prop.name}.${nested.name}`, violations);
					}
				}
			}
		}
	}
}

function makeExecuteContext({ params, credentials = { baseUrl: 'https://sceneflux.ai', apiKey: 'sf_YOUR_API_KEY' }, httpMock, continueOnFail = false }) {
	const calls = [];
	const node = {
		id: 'node-1',
		name: 'SceneFlux',
		type: 'n8n-nodes-sceneflux.sceneFlux',
		typeVersion: 1,
		position: [0, 0],
		parameters: params,
	};
	return {
		calls,
		context: {
			getInputData: () => [{ json: {} }],
			getCredentials: async () => credentials,
			getNodeParameter: (name, _index, fallback) =>
				Object.prototype.hasOwnProperty.call(params, name) ? params[name] : fallback,
			getNode: () => node,
			continueOnFail: () => continueOnFail,
			helpers: {
				httpRequestWithAuthentication: async (_credName, options) => {
					calls.push(options);
					return httpMock(options, calls.length);
				},
			},
		},
	};
}

function makeWebhookContext({ params, headers = {}, body = {}, rawBody }) {
	let statusCode = 200;
	let responseJson = null;
	return {
		getResponse: () => ({ statusCode, responseJson }),
		context: {
			getRequestObject: () => ({ rawBody }),
			getResponseObject: () => ({
				status(code) {
					statusCode = code;
					return {
						json(payload) {
							responseJson = payload;
						},
					};
				},
			}),
			getHeaderData: () => headers,
			getBodyData: () => body,
			getNodeParameter: (name, fallback) =>
				Object.prototype.hasOwnProperty.call(params, name) ? params[name] : fallback,
			helpers: {
				returnJsonArray: (items) => items.map((json) => ({ json })),
			},
		},
	};
}

test('package metadata, dist targets, and hard n8n constraints', () => {
	const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
	assert.equal(pkg.name, '@sceneflux/n8n-nodes-sceneflux');
	assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
	assert.equal(pkg.license, 'MIT');
	assert.equal(pkg.homepage, 'https://sceneflux.ai/integrations/n8n');
	assert.match(pkg.repository.url, /github\.com\/sceneflux\/n8n-nodes-sceneflux/);
	assert.match(pkg.author.email, /@sceneflux\.ai$/);
	assert.ok(pkg.keywords.includes('n8n-community-node-package'));
	assert.equal(pkg.dependencies, undefined);

	for (const entry of [...pkg.n8n.credentials, ...pkg.n8n.nodes]) {
		assert.ok(existsSync(join(root, entry)), `Missing compiled entry: ${entry}`);
	}

	const sources = [
		...walkFiles(join(root, 'credentials')),
		...walkFiles(join(root, 'nodes')),
	].filter((file) => file.endsWith('.ts'));

	for (const file of sources) {
		const content = readFileSync(file, 'utf8');
		assert.doesNotMatch(content, /\bprocess\.env\b/, `${file} must not read process.env`);
		assert.doesNotMatch(content, /['"](?:node:)?fs(?:\/promises)?['"]/, `${file} must not import fs`);
		assert.doesNotMatch(content, /['"](?:node:)?child_process['"]/, `${file} must not import child_process`);
		assert.doesNotMatch(content, /\bfetch\s*\(/, `${file} must use n8n httpRequestWithAuthentication`);
		assert.doesNotMatch(content, /api\.sceneflux\.ai/, `${file} must not use nonexistent api.sceneflux.ai`);
		assert.doesNotMatch(content, /X-SceneFlux-Signature/i, `${file} must use SceneFlux-Signature`);
	}
});

test('all node and credential option lists are sorted alphabetically by name', () => {
	const violations = [];
	checkAlphabeticalOptions(new SceneFluxApi().properties, 'SceneFluxApi', violations);
	checkAlphabeticalOptions(new SceneFlux().description.properties, 'SceneFlux', violations);
	checkAlphabeticalOptions(new SceneFluxTrigger().description.properties, 'SceneFluxTrigger', violations);
	assert.deepEqual(violations, []);
});

test('credential test targets live GET /v1/session endpoint', () => {
	const cred = new SceneFluxApi();
	assert.equal(cred.name, 'sceneFluxApi');
	assert.equal(cred.test.request.url, '/v1/session');
	assert.equal(cred.test.request.method, 'GET');
	assert.equal(cred.properties.find((p) => p.name === 'baseUrl')?.default, 'https://sceneflux.ai');
	assert.equal(cred.properties.find((p) => p.name === 'apiKey')?.typeOptions?.password, true);
});

test('normalizeBaseUrl strips trailing slashes and /v1 suffix', () => {
	assert.equal(normalizeBaseUrl(undefined), 'https://sceneflux.ai');
	assert.equal(normalizeBaseUrl('https://sceneflux.ai/'), 'https://sceneflux.ai');
	assert.equal(normalizeBaseUrl('https://sceneflux.ai/v1/'), 'https://sceneflux.ai');
	assert.equal(normalizeBaseUrl('https://staging.sceneflux.ai/V1'), 'https://staging.sceneflux.ai');
	assert.throws(() => normalizeBaseUrl(''), /Base URL is required/);
	assert.throws(() => normalizeBaseUrl('ftp://sceneflux.ai'), /valid HTTP or HTTPS/);
});

test('resolveIdempotencyKey generates UUIDv4 and validates bounds', () => {
	const generated = resolveIdempotencyKey('');
	assert.match(generated, /^[0-9a-f-]{36}$/i);
	assert.equal(resolveIdempotencyKey('wf-run-001', '-quote'), 'wf-run-001-quote');
	assert.throws(() => resolveIdempotencyKey('short'), /between 8 and 200/);
	assert.throws(() => resolveIdempotencyKey('a'.repeat(195), '-quote'), /between 8 and 194/);
});

test('linkExpiryFromPresignedUrl parses X-Amz-Date and X-Amz-Expires', () => {
	const url =
		'https://r2.example/video.mp4?X-Amz-Date=20261222T100000Z&X-Amz-Expires=600&X-Amz-Signature=abc';
	assert.equal(linkExpiryFromPresignedUrl(url), '2026-12-22T10:10:00.000Z');
	assert.equal(linkExpiryFromPresignedUrl('https://example.com/plain.mp4'), null);
	assert.equal(linkExpiryFromPresignedUrl('not-a-url'), null);
});

test('buildScriptQuoteBody validates required fields and omits blanks', () => {
	const body = buildScriptQuoteBody({
		script: '  Hello documentary world.  ',
		voiceId: ' aurora ',
		backgroundId: 'bg-2',
		subtitles: true,
		music: false,
		draftRevision: 2,
		language: 'en',
		accent: '   ',
		tier: 'high_quality',
		musicVolumePercent: 19.6,
	});
	assert.deepEqual(body, {
		draftRevision: 2,
		input: {
			mode: 'script',
			script: 'Hello documentary world.',
			voiceId: 'aurora',
			backgroundId: 'bg-2',
			subtitles: true,
			music: false,
			language: 'en',
			tier: 'high_quality',
			musicVolumePercent: 20,
		},
	});
	assert.deepEqual(cleanQuery({ language: 'en', q: '', tier: undefined, limit: 10 }), {
		language: 'en',
		limit: 10,
	});
	assert.throws(
		() =>
			buildScriptQuoteBody({
				script: '   ',
				voiceId: 'aurora',
				backgroundId: 'bg-0',
				subtitles: true,
				music: true,
				draftRevision: 1,
			}),
		/Script is required/,
	);
});

test('formatApiError returns friendly messages for SceneFlux HTTP status codes', () => {
	const e401 = formatApiError({ statusCode: 401, response: { data: { requestId: 'req-1' } } });
	assert.match(e401.message, /Invalid or revoked SceneFlux API key/);
	assert.match(e401.message, /req-1/);

	const e402 = formatApiError({
		response: { status: 402, data: { code: 'INSUFFICIENT_CREDITS', message: 'Not enough credits.' } },
	});
	assert.match(e402.message, /Not enough credits\./);
	assert.match(e402.message, /pricing/);

	const e404 = formatApiError({ statusCode: 404 }, 'Job');
	assert.equal(e404.message, 'Job not found.');

	const e410 = formatApiError({ statusCode: 410 });
	assert.match(e410.message, /7-day retention/);

	const e429 = formatApiError({
		statusCode: 429,
		response: {
			headers: { 'Retry-After': '42' },
			data: JSON.stringify({ code: 'RATE_LIMITED', message: 'Too many requests.' }),
		},
	});
	assert.equal(e429.retryAfter, 42);
	assert.match(e429.message, /Retry after 42 seconds/);
});

test('verifySceneFluxSignature enforces HMAC-SHA256, replay window, and strict format', () => {
	const secret = 'test-signing-secret-12345';
	const body = '{"id":"evt-1","type":"job.succeeded","data":{"jobId":"j-1"}}';
	const nowMs = Date.UTC(2026, 11, 22, 10, 0, 0);
	const ts = Math.floor(nowMs / 1000);

	assert.deepEqual(
		verifySceneFluxSignature(body, sign(secret, body, ts), secret, 300, nowMs),
		{ valid: true, timestamp: ts },
	);
	assert.deepEqual(
		verifySceneFluxSignature(body, sign(secret, body, ts - 300), secret, 300, nowMs),
		{ valid: true, timestamp: ts - 300 },
	);

	assert.equal(
		verifySceneFluxSignature(body, sign(secret, body, ts - 301), secret, 300, nowMs).valid,
		false,
	);
	assert.equal(
		verifySceneFluxSignature(body, sign(secret, body, ts + 301), secret, 300, nowMs).valid,
		false,
	);
	assert.equal(
		verifySceneFluxSignature(`${body} `, sign(secret, body, ts), secret, 300, nowMs).valid,
		false,
	);
	assert.equal(verifySceneFluxSignature(body, '', secret, 300, nowMs).valid, false);
	assert.equal(verifySceneFluxSignature(body, `t=abc,v1=${'0'.repeat(64)}`, secret, 300, nowMs).valid, false);
	assert.equal(verifySceneFluxSignature(body, `t=${ts},v1=deadbeef`, secret, 300, nowMs).valid, false);
});

test('SceneFlux action node executes account, catalog, and two-step video operations', async () => {
	const node = new SceneFlux();

	// Account: Get Account & Credits
	const acct = makeExecuteContext({
		params: { resource: 'account', operation: 'getSession' },
		httpMock: async () => ({ credits: { available: 120, held: 0 } }),
	});
	const acctOut = await node.execute.call(acct.context);
	assert.equal(acct.calls[0].url, 'https://sceneflux.ai/v1/session');
	assert.equal(acctOut[0][0].json.credits.available, 120);

	// Catalog: Get compact mode
	const cat = makeExecuteContext({
		params: {
			resource: 'catalog',
			operation: 'getCatalog',
			catalogOptions: { includeFullLists: false },
		},
		httpMock: async () => ({ version: '1', voices: ['a', 'b'], tracks: ['t1'] }),
	});
	const catOut = await node.execute.call(cat.context);
	assert.equal(catOut[0][0].json.voiceCount, 2);
	assert.equal(catOut[0][0].json.trackCount, 1);
	assert.equal(catOut[0][0].json.voices, undefined);

	// Video: Create (two-step quote -> job with deterministic keys)
	const create = makeExecuteContext({
		params: {
			resource: 'video',
			operation: 'create',
			script: 'Roman concrete lasted two millennia.',
			voiceId: 'aurora',
			backgroundId: 'bg-0',
			language: 'en',
			subtitles: true,
			music: true,
			autoRender: true,
			additionalFields: { idempotencyKey: 'wf-batch-001', maxCredits: 50, tier: 'standard' },
		},
		httpMock: async (_opts, n) =>
			n === 1
				? { id: 'q-123', creditsMin: 12, creditsMax: 16 }
				: { id: 'j-456', status: 'queued', credits: 16, creditStatus: 'held' },
	});
	const createOut = await node.execute.call(create.context);
	assert.equal(create.calls.length, 2);
	assert.equal(create.calls[0].url, 'https://sceneflux.ai/v1/quotes');
	assert.equal(create.calls[0].headers['Idempotency-Key'], 'wf-batch-001-quote');
	assert.equal(create.calls[1].url, 'https://sceneflux.ai/v1/jobs');
	assert.equal(create.calls[1].headers['Idempotency-Key'], 'wf-batch-001-job');
	assert.deepEqual(create.calls[1].body, {
		quoteId: 'q-123',
		draftRevision: 1,
		autoRender: true,
	});
	assert.equal(createOut[0][0].json.id, 'j-456');
	assert.equal(createOut[0][0].json.quote.id, 'q-123');

	// Video: Create aborts before /v1/jobs when creditsMax exceeds maxCredits
	const capped = makeExecuteContext({
		params: {
			resource: 'video',
			operation: 'create',
			script: 'Expensive script.',
			voiceId: 'aurora',
			backgroundId: 'bg-0',
			additionalFields: { maxCredits: 10 },
		},
		httpMock: async () => ({ id: 'q-999', creditsMin: 20, creditsMax: 30 }),
	});
	await assert.rejects(
		() => node.execute.call(capped.context),
		/exceeds the configured safety cap/,
	);
	assert.equal(capped.calls.length, 1);

	// Video: Get Download Link extracts 302 Location + expiry
	const link = makeExecuteContext({
		params: { resource: 'video', operation: 'getDownloadLink', jobId: ' j-456 ' },
		httpMock: async () => ({
			statusCode: 302,
			headers: {
				Location:
					'https://r2.example/sceneflux.mp4?X-Amz-Date=20261222T120000Z&X-Amz-Expires=600',
			},
		}),
	});
	const linkOut = await node.execute.call(link.context);
	assert.equal(link.calls[0].disableFollowRedirect, true);
	assert.equal(linkOut[0][0].json.jobId, 'j-456');
	assert.equal(linkOut[0][0].json.expiresAt, '2026-12-22T12:10:00.000Z');

	// Video: Cancel with continueOnFail on 404
	const failed = makeExecuteContext({
		params: { resource: 'video', operation: 'cancel', jobId: 'missing-id' },
		continueOnFail: true,
		httpMock: async () => {
			const error = new Error('Not found');
			error.statusCode = 404;
			throw error;
		},
	});
	const failedOut = await node.execute.call(failed.context);
	assert.match(failedOut[0][0].json.error, /Job not found\./);
});

test('SceneFluxTrigger verifies signatures, handles missing rawBody, and filters events', async () => {
	const trigger = new SceneFluxTrigger();
	const secret = 'test-trigger-signing-secret';
	const payload = { id: 'evt-42', type: 'job.succeeded', data: { jobId: 'j-1' } };
	const rawBody = JSON.stringify(payload);
	const ts = Math.floor(Date.now() / 1000);

	// Valid signature and subscribed event
	const ok = makeWebhookContext({
		params: {
			events: ['job.succeeded', 'job.failed'],
			options: { webhookSecret: secret, toleranceSeconds: 300 },
		},
		headers: {
			'SceneFlux-Signature': sign(secret, rawBody, ts),
			'SceneFlux-Event-Id': 'evt-42',
		},
		body: payload,
		rawBody: Buffer.from(rawBody, 'utf8'),
	});
	const okOut = await trigger.webhook.call(ok.context);
	assert.equal(okOut.workflowData[0][0].json.eventId, 'evt-42');
	assert.equal(okOut.workflowData[0][0].json.type, 'job.succeeded');

	// Invalid signature returns 401
	const badSig = makeWebhookContext({
		params: {
			events: ['job.succeeded'],
			options: { webhookSecret: secret, toleranceSeconds: 300 },
		},
		headers: { 'SceneFlux-Signature': sign('wrong', rawBody, ts) },
		body: payload,
		rawBody: Buffer.from(rawBody, 'utf8'),
	});
	const badOut = await trigger.webhook.call(badSig.context);
	assert.deepEqual(badOut, { noWebhookResponse: true });
	assert.equal(badSig.getResponse().statusCode, 401);

	// Missing rawBody fails closed with 401
	const noRaw = makeWebhookContext({
		params: {
			events: ['job.succeeded'],
			options: { webhookSecret: secret, toleranceSeconds: 300 },
		},
		headers: { 'SceneFlux-Signature': sign(secret, rawBody, ts) },
		body: payload,
		rawBody: undefined,
	});
	const noRawOut = await trigger.webhook.call(noRaw.context);
	assert.deepEqual(noRawOut, { noWebhookResponse: true });
	assert.equal(noRaw.getResponse().statusCode, 401);

	// Unsubscribed event is ignored
	const ignored = makeWebhookContext({
		params: {
			events: ['job.failed'],
			options: { webhookSecret: secret, toleranceSeconds: 300 },
		},
		headers: { 'SceneFlux-Signature': sign(secret, rawBody, ts) },
		body: payload,
		rawBody: Buffer.from(rawBody, 'utf8'),
	});
	const ignoredOut = await trigger.webhook.call(ignored.context);
	assert.deepEqual(ignoredOut, {});
});
