import { createHmac, timingSafeEqual } from 'node:crypto';

export interface SignatureVerificationResult {
	valid: boolean;
	reason?: string;
	timestamp?: number;
}

/**
 * Verifies SceneFlux's `SceneFlux-Signature` header (`t=<unix>,v1=<hex>`)
 * using HMAC-SHA256 over `<t>.<rawBody>`, a replay window, and constant-time comparison.
 */
export function verifySceneFluxSignature(
	rawBody: string,
	signatureHeader: string | undefined,
	secret: string,
	toleranceSeconds = 300,
	nowMs = Date.now(),
): SignatureVerificationResult {
	if (!signatureHeader || !signatureHeader.trim()) {
		return { valid: false, reason: 'Missing SceneFlux-Signature header.' };
	}

	let timestampRaw: string | undefined;
	const signatures: string[] = [];

	for (const segment of signatureHeader.split(',')) {
		const index = segment.indexOf('=');
		if (index <= 0) continue;
		const key = segment.slice(0, index).trim();
		const value = segment.slice(index + 1).trim();
		if (key === 't' && !timestampRaw) {
			timestampRaw = value;
		} else if (key === 'v1' && value) {
			signatures.push(value);
		}
	}

	if (!timestampRaw || !/^\d+$/.test(timestampRaw)) {
		return { valid: false, reason: 'Invalid timestamp in SceneFlux-Signature header.' };
	}

	const timestamp = Number(timestampRaw);
	if (!Number.isSafeInteger(timestamp)) {
		return { valid: false, reason: 'Timestamp out of safe integer range.' };
	}

	if (signatures.length === 0) {
		return { valid: false, reason: 'Missing v1 signature in SceneFlux-Signature header.' };
	}

	const nowSeconds = nowMs / 1000;
	if (Math.abs(nowSeconds - timestamp) > toleranceSeconds) {
		return {
			valid: false,
			reason: `Webhook timestamp outside the ${toleranceSeconds}-second tolerance window.`,
			timestamp,
		};
	}

	const expectedHex = createHmac('sha256', secret)
		.update(`${timestamp}.${rawBody}`)
		.digest('hex');
	const expected = Buffer.from(expectedHex, 'hex');

	for (const candidate of signatures) {
		if (!/^[0-9a-f]{64}$/i.test(candidate)) continue;
		const received = Buffer.from(candidate, 'hex');
		if (expected.length === received.length && timingSafeEqual(expected, received)) {
			return { valid: true, timestamp };
		}
	}

	return { valid: false, reason: 'Webhook signature mismatch.', timestamp };
}
