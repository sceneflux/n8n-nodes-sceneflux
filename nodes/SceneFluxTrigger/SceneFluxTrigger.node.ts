import type {
	IDataObject,
	IHookFunctions,
	INodeType,
	INodeTypeDescription,
	IWebhookFunctions,
	IWebhookResponseData,
} from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';
import { extractHeaderValue } from '../SceneFlux/helpers';
import { verifySceneFluxSignature } from './signature';

export class SceneFluxTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'SceneFlux Trigger',
		name: 'sceneFluxTrigger',
		icon: { light: 'file:sceneflux.svg', dark: 'file:sceneflux.dark.svg' },
		group: ['trigger'],
		version: 1,
		subtitle: '={{$parameter["events"].join(", ")}}',
		description: 'Listen for signed SceneFlux webhook events',
		defaults: {
			name: 'SceneFlux Trigger',
		},
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		webhooks: [
			{
				name: 'default',
				httpMethod: 'POST',
				responseMode: 'onReceived',
				path: 'webhook',
			},
		],
		properties: [
			{
				displayName: 'Events',
				name: 'events',
				type: 'multiOptions',
				required: true,
				default: ['job.succeeded', 'job.failed'],
				description:
					'SceneFlux webhook event types to emit. Register this node webhook URL in SceneFlux Studio under Developers → Webhooks.',
				options: [
					{
						name: 'Export Failed',
						value: 'export.failed',
						description: 'An edited project export failed and credits were returned',
					},
					{
						name: 'Export Succeeded',
						value: 'export.succeeded',
						description: 'An edited project export finished and is ready to download',
					},
					{
						name: 'Job Cancelled',
						value: 'job.cancelled',
						description: 'A video job was cancelled and held credits were returned',
					},
					{
						name: 'Job Failed',
						value: 'job.failed',
						description: 'A video job failed and held credits were returned',
					},
					{
						name: 'Job Succeeded',
						value: 'job.succeeded',
						description: 'A video job finished and is ready for download or editing',
					},
					{
						name: 'Project Deleted',
						value: 'project.deleted',
						description: 'A project and its rendered media were deleted after retention ended',
					},
					{
						name: 'Project Expiring',
						value: 'project.expiring',
						description: 'A project is approaching its retention expiration window',
					},
					{
						name: 'Project Narration Completed',
						value: 'project.narration_completed',
						description: 'Background narration finished for a storyboard project',
					},
					{
						name: 'Project Narration Paused',
						value: 'project.narration_paused',
						description: 'Background narration paused and requires attention',
					},
					{
						name: 'Script Failed',
						value: 'script.failed',
						description: 'An AI script generation failed and credits were returned',
					},
					{
						name: 'Script Succeeded',
						value: 'script.succeeded',
						description: 'An AI script generation finished',
					},
					{
						name: 'Webhook Test',
						value: 'webhook.test',
						description: 'A signed test delivery sent from SceneFlux Studio',
					},
				],
			},
			{
				displayName:
					'Copy this node’s webhook URL into SceneFlux Studio under Developers → Webhooks (API keys cannot register webhooks). Optionally paste the whsec_... signing secret under Options to verify SceneFlux-Signature.',
				name: 'manualWebhookNotice',
				type: 'notice',
				default: '',
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				options: [
					{
						displayName: 'Timestamp Tolerance (Seconds)',
						name: 'toleranceSeconds',
						type: 'number',
						typeOptions: {
							minValue: 1,
							maxValue: 3600,
						},
						default: 300,
						description:
							'Maximum allowed clock skew between the SceneFlux-Signature timestamp and the current time to protect against replay attacks',
					},
					{
						displayName: 'Webhook Signing Secret',
						name: 'webhookSecret',
						type: 'string',
						typeOptions: { password: true },
						default: '',
						description:
							'Signing secret (whsec_...) shown once when creating the webhook endpoint in SceneFlux Studio. When set, every request is verified against SceneFlux-Signature.',
					},
				],
			},
		],
	};

	// SceneFlux's /v1/webhooks management routes accept owner browser sessions
	// only (API keys return 403). Endpoints are managed manually in SceneFlux Studio.
	webhookMethods = {
		default: {
			async checkExists(this: IHookFunctions): Promise<boolean> {
				return true;
			},
			async create(this: IHookFunctions): Promise<boolean> {
				return true;
			},
			async delete(this: IHookFunctions): Promise<boolean> {
				return true;
			},
		},
	};

	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		const req = this.getRequestObject() as { rawBody?: Buffer | string };
		const res = this.getResponseObject();
		const headers = this.getHeaderData() as Record<string, unknown>;
		const body = (this.getBodyData() ?? {}) as IDataObject;
		const events = this.getNodeParameter('events') as string[];
		const options = this.getNodeParameter('options', {}) as IDataObject;
		const webhookSecret =
			typeof options.webhookSecret === 'string' ? options.webhookSecret.trim() : '';

		if (webhookSecret) {
			const toleranceSeconds =
				typeof options.toleranceSeconds === 'number' ? options.toleranceSeconds : 300;
			const signatureHeader = extractHeaderValue(headers, 'sceneflux-signature');
			const rawBody = Buffer.isBuffer(req.rawBody)
				? req.rawBody.toString('utf8')
				: typeof req.rawBody === 'string'
					? req.rawBody
					: null;

			if (rawBody === null) {
				res.status(401).json({
					error: 'Unable to verify SceneFlux webhook signature because the raw request body is unavailable.',
				});
				return { noWebhookResponse: true };
			}

			const verification = verifySceneFluxSignature(
				rawBody,
				signatureHeader,
				webhookSecret,
				toleranceSeconds,
			);
			if (!verification.valid) {
				res.status(401).json({
					error: verification.reason ?? 'Invalid SceneFlux webhook signature.',
				});
				return { noWebhookResponse: true };
			}
		}

		const eventType = typeof body.type === 'string' ? body.type : '';
		if (events.length > 0 && !events.includes(eventType)) {
			return {};
		}

		const eventId =
			extractHeaderValue(headers, 'sceneflux-event-id') ??
			(typeof body.id === 'string' ? body.id : undefined);

		const output: IDataObject = {
			...body,
			...(eventId ? { eventId } : {}),
		};

		return {
			workflowData: [this.helpers.returnJsonArray([output])],
		};
	}
}
