import { randomUUID } from 'node:crypto';
import type { IDataObject } from 'n8n-workflow';

export const DEFAULT_BASE_URL = 'https://sceneflux.ai';
export const IDEMPOTENCY_MIN_LENGTH = 8;
export const IDEMPOTENCY_MAX_LENGTH = 200;

export function normalizeBaseUrl(raw: string | undefined): string {
	const trimmed = (raw ?? DEFAULT_BASE_URL).trim();
	if (!trimmed) {
		throw new Error('Base URL is required.');
	}
	const normalized = trimmed.replace(/\/+$/, '').replace(/\/v1$/i, '');
	if (!/^https?:\/\/[^/\s]+/i.test(normalized)) {
		throw new Error(
			'Base URL must be a valid HTTP or HTTPS origin (for example https://sceneflux.ai).',
		);
	}
	return normalized;
}

export function resolveIdempotencyKey(raw: string | undefined, suffix = ''): string {
	const trimmed = (raw ?? '').trim();
	const base = trimmed || randomUUID();
	const full = `${base}${suffix}`;
	if (base.length < IDEMPOTENCY_MIN_LENGTH || full.length > IDEMPOTENCY_MAX_LENGTH) {
		const maxBase = IDEMPOTENCY_MAX_LENGTH - suffix.length;
		throw new Error(
			`Idempotency Key must be between ${IDEMPOTENCY_MIN_LENGTH} and ${maxBase} characters.`,
		);
	}
	return full;
}

export function extractHeaderValue(
	headers: Record<string, unknown> | undefined,
	name: string,
): string | undefined {
	if (!headers) return undefined;
	const lower = name.toLowerCase();
	for (const [key, value] of Object.entries(headers)) {
		if (key.toLowerCase() !== lower) continue;
		if (typeof value === 'string') return value;
		if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
	}
	return undefined;
}

export function linkExpiryFromPresignedUrl(location: string): string | null {
	try {
		const url = new URL(location);
		const amzDate = url.searchParams.get('X-Amz-Date');
		const amzExpires = url.searchParams.get('X-Amz-Expires');
		if (!amzDate || !amzExpires) return null;
		const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(amzDate);
		if (!match) return null;
		const [, year, month, day, hour, minute, second] = match;
		const issuedMs = Date.UTC(
			Number(year),
			Number(month) - 1,
			Number(day),
			Number(hour),
			Number(minute),
			Number(second),
		);
		const ttlSeconds = Number(amzExpires);
		if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) return null;
		return new Date(issuedMs + ttlSeconds * 1000).toISOString();
	} catch {
		return null;
	}
}

export function buildScriptQuoteBody(params: {
	script: string;
	voiceId: string;
	backgroundId: string;
	subtitles: boolean;
	music: boolean;
	draftRevision: number;
	language?: string;
	accent?: string;
	tier?: string;
	motionGraphics?: boolean;
	musicTrackId?: string;
	musicVolumePercent?: number;
}): IDataObject {
	const script = params.script.trim();
	if (!script) {
		throw new Error('Script is required.');
	}
	const voiceId = params.voiceId.trim();
	if (!voiceId) {
		throw new Error('Voice ID is required.');
	}
	const backgroundId = params.backgroundId.trim() || 'bg-0';

	const input: IDataObject = {
		mode: 'script',
		script,
		voiceId,
		backgroundId,
		subtitles: params.subtitles,
		music: params.music,
	};

	const language = params.language?.trim();
	if (language) input.language = language;
	const accent = params.accent?.trim();
	if (accent) input.accent = accent;
	const tier = params.tier?.trim();
	if (tier) input.tier = tier;
	if (typeof params.motionGraphics === 'boolean') {
		input.motionGraphics = params.motionGraphics;
	}
	const musicTrackId = params.musicTrackId?.trim();
	if (musicTrackId) input.musicTrackId = musicTrackId;
	if (
		typeof params.musicVolumePercent === 'number' &&
		Number.isFinite(params.musicVolumePercent)
	) {
		input.musicVolumePercent = Math.round(params.musicVolumePercent);
	}

	return {
		draftRevision: params.draftRevision || 1,
		input,
	};
}

interface ParsedErrorDetails {
	status?: number;
	code?: string;
	message: string;
	retryAfter?: number;
	requestId?: string;
	retryable?: boolean;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
		return value as Record<string, unknown>;
	}
	if (typeof value === 'string') {
		try {
			const parsed: unknown = JSON.parse(value);
			if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
				return parsed as Record<string, unknown>;
			}
		} catch {
			return undefined;
		}
	}
	return undefined;
}

export function formatApiError(error: unknown, resourceLabel = 'Resource'): ParsedErrorDetails {
	const err = asRecord(error) ?? {};
	const response = asRecord(err.response);
	const context = asRecord(err.context);
	const rawBody = response?.data ?? response?.body ?? context?.data;
	const body = asRecord(rawBody);
	const headers = asRecord(response?.headers);

	const rawStatus = err.httpCode ?? err.statusCode ?? response?.status ?? response?.statusCode;
	const parsedStatus = rawStatus !== undefined ? Number(rawStatus) : undefined;
	const status = Number.isFinite(parsedStatus) ? parsedStatus : undefined;

	const code = typeof body?.code === 'string' ? body.code : undefined;
	const apiMessage = typeof body?.message === 'string' ? body.message : undefined;
	const requestId = typeof body?.requestId === 'string' ? body.requestId : undefined;
	const retryable = typeof body?.retryable === 'boolean' ? body.retryable : undefined;

	const retryHeader = extractHeaderValue(headers, 'retry-after');
	const retryAfterCandidate =
		typeof body?.retryAfter === 'number'
			? body.retryAfter
			: retryHeader !== undefined
				? Number(retryHeader)
				: undefined;
	const retryAfter =
		retryAfterCandidate !== undefined && Number.isFinite(retryAfterCandidate)
			? retryAfterCandidate
			: undefined;

	let baseMessage: string;
	switch (status) {
		case 401:
			baseMessage =
				'Invalid or revoked SceneFlux API key. Check your credential or create a key at https://sceneflux.ai/studio/integrations.';
			break;
		case 402:
			baseMessage = `${apiMessage ?? 'Insufficient SceneFlux credits or restricted account.'} Top up or review your plan at https://sceneflux.ai/pricing.`;
			break;
		case 403:
			baseMessage =
				apiMessage ??
				'This API key lacks the required scope. Check its permissions at https://sceneflux.ai/studio/integrations.';
			break;
		case 404:
			baseMessage = apiMessage ?? `${resourceLabel} not found.`;
			break;
		case 409:
			baseMessage =
				apiMessage ??
				'Request conflict. The quote may be expired or already used, or the Idempotency-Key was reused with a different request body.';
			break;
		case 410:
			baseMessage =
				apiMessage ??
				'This video has expired and was deleted after the 7-day retention window.';
			break;
		case 429: {
			const retryNote =
				retryAfter !== undefined ? ` Retry after ${retryAfter} seconds.` : '';
			baseMessage = `${apiMessage ?? 'SceneFlux rate limit or daily quota reached.'}${retryNote}`;
			break;
		}
		default:
			baseMessage =
				apiMessage ??
				(error instanceof Error ? error.message : 'Unexpected SceneFlux API error.');
			break;
	}

	const message = requestId ? `${baseMessage} (requestId: ${requestId})` : baseMessage;
	return { status, code, message, retryAfter, requestId, retryable };
}

export function cleanQuery(params: IDataObject): IDataObject {
	const cleaned: IDataObject = {};
	for (const [key, value] of Object.entries(params)) {
		if (value === undefined || value === null || value === '') continue;
		cleaned[key] = value;
	}
	return cleaned;
}

export function toDataObject(value: unknown): IDataObject {
	if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
		return value as IDataObject;
	}
	return { value: value as IDataObject[string] };
}
