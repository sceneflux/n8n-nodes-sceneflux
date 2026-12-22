import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import {
	buildScriptQuoteBody,
	cleanQuery,
	extractHeaderValue,
	formatApiError,
	linkExpiryFromPresignedUrl,
	normalizeBaseUrl,
	resolveIdempotencyKey,
	toDataObject,
} from './helpers';

export class SceneFlux implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'SceneFlux',
		name: 'sceneFlux',
		icon: { light: 'file:sceneflux.svg', dark: 'file:sceneflux.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Turn scripts into narrated long-form videos with SceneFlux AI',
		defaults: {
			name: 'SceneFlux',
		},
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [
			{
				name: 'sceneFluxApi',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Account',
						value: 'account',
					},
					{
						name: 'Catalog',
						value: 'catalog',
					},
					{
						name: 'Video',
						value: 'video',
					},
				],
				default: 'video',
			},

			// Account operations
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['account'],
					},
				},
				options: [
					{
						name: 'Get Account & Credits',
						value: 'getSession',
						description: 'Get account details, available and held credits, scopes, and plan entitlements',
						action: 'Get account and credits',
					},
					{
						name: 'Get Credit Lots',
						value: 'getCreditLots',
						description: 'List spendable credit lots in consumption order along with any debt',
						action: 'Get credit lots',
					},
					{
						name: 'Get Usage',
						value: 'getUsage',
						description: 'Get today’s API and MCP usage against the plan limits',
						action: 'Get API usage',
					},
				],
				default: 'getSession',
			},

			// Catalog operations
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['catalog'],
					},
				},
				options: [
					{
						name: 'Get',
						value: 'getCatalog',
						description: 'Get available backgrounds, templates, languages, and upload limits',
						action: 'Get catalog',
					},
					{
						name: 'List Languages',
						value: 'listLanguages',
						description: 'List narration languages, accents, and voice tier availability',
						action: 'List languages',
					},
					{
						name: 'List Music',
						value: 'listMusic',
						description: 'Browse and search background music tracks',
						action: 'List music tracks',
					},
					{
						name: 'List Voices',
						value: 'listVoices',
						description: 'Browse and filter narration voices for a language',
						action: 'List voices',
					},
				],
				default: 'listVoices',
			},

			// Video operations
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['video'],
					},
				},
				options: [
					{
						name: 'Cancel',
						value: 'cancel',
						description: 'Cancel a running video job and release held credits',
						action: 'Cancel a video job',
					},
					{
						name: 'Create',
						value: 'create',
						description: 'Price a script with POST /v1/quotes and start generation with POST /v1/jobs',
						action: 'Create a video',
					},
					{
						name: 'Create From Quote',
						value: 'createFromQuote',
						description: 'Start video generation from an existing quote ID',
						action: 'Create a video from a quote',
					},
					{
						name: 'Create Quote',
						value: 'createQuote',
						description: 'Estimate credits for a script before spending any credits',
						action: 'Create a quote for a script',
					},
					{
						name: 'Get Download Link',
						value: 'getDownloadLink',
						description: 'Get a short-lived signed MP4 download URL for a finished video',
						action: 'Get video download link',
					},
					{
						name: 'Get Status',
						value: 'getStatus',
						description: 'Get the current status, stage, progress, and credit state of a video job',
						action: 'Get video job status',
					},
					{
						name: 'List',
						value: 'list',
						description: 'List video jobs newest first, optionally filtered by status',
						action: 'List video jobs',
					},
				],
				default: 'create',
			},

			// Catalog: Get
			{
				displayName: 'Options',
				name: 'catalogOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: {
					show: {
						resource: ['catalog'],
						operation: ['getCatalog'],
					},
				},
				options: [
					{
						displayName: 'Include Full Voice and Track Lists',
						name: 'includeFullLists',
						type: 'boolean',
						default: false,
						description:
							'Whether to return full voice and music arrays. When off, only voiceCount and trackCount are returned to keep responses compact.',
					},
				],
			},

			// Catalog: List Voices
			{
				displayName: 'Language',
				name: 'voiceLanguage',
				type: 'string',
				required: true,
				default: 'en',
				displayOptions: {
					show: {
						resource: ['catalog'],
						operation: ['listVoices'],
					},
				},
				description: 'Base BCP 47 language code from List Languages (for example en or es)',
			},
			{
				displayName: 'Filters',
				name: 'voiceFilters',
				type: 'collection',
				placeholder: 'Add Filter',
				default: {},
				displayOptions: {
					show: {
						resource: ['catalog'],
						operation: ['listVoices'],
					},
				},
				options: [
					{
						displayName: 'Accent',
						name: 'accent',
						type: 'string',
						default: '',
						description: 'Comma-separated accent locales (for example en-GB,en-US)',
					},
					{
						displayName: 'Age Group',
						name: 'ageGroup',
						type: 'string',
						default: '',
						description: 'Comma-separated age groups: young, middle_aged, old',
					},
					{
						displayName: 'Cursor',
						name: 'cursor',
						type: 'string',
						default: '',
						description: 'Pagination cursor from a previous response',
					},
					{
						displayName: 'Gender',
						name: 'gender',
						type: 'string',
						default: '',
						description: 'Comma-separated genders: female, male, neutral',
					},
					{
						displayName: 'Limit',
						name: 'limit',
						type: 'number',
						typeOptions: {
							minValue: 1,
							maxValue: 100,
						},
						default: 50,
						description: 'Max number of results to return',
					},
					{
						displayName: 'Search Query',
						name: 'q',
						type: 'string',
						default: '',
						description: 'Search voices by name',
					},
					{
						displayName: 'Sort',
						name: 'sort',
						type: 'options',
						options: [
							{
								name: 'Most Used',
								value: 'most_used',
							},
							{
								name: 'Newest',
								value: 'newest',
							},
							{
								name: 'Recommended',
								value: 'recommended',
							},
						],
						default: 'recommended',
					},
					{
						displayName: 'Tier',
						name: 'tier',
						type: 'options',
						options: [
							{
								name: 'All',
								value: '',
							},
							{
								name: 'High Quality',
								value: 'high_quality',
							},
							{
								name: 'Standard',
								value: 'standard',
							},
						],
						default: '',
					},
					{
						displayName: 'Use Case',
						name: 'useCase',
						type: 'string',
						default: '',
						description: 'Comma-separated use cases (for example documentary,narration)',
					},
				],
			},

			// Catalog: List Music
			{
				displayName: 'Filters',
				name: 'musicFilters',
				type: 'collection',
				placeholder: 'Add Filter',
				default: {},
				displayOptions: {
					show: {
						resource: ['catalog'],
						operation: ['listMusic'],
					},
				},
				options: [
					{
						displayName: 'Cursor',
						name: 'cursor',
						type: 'string',
						default: '',
						description: 'Pagination cursor from a previous response',
					},
					{
						displayName: 'Genre',
						name: 'genre',
						type: 'options',
						options: [
							{
								name: 'All',
								value: '',
							},
							{
								name: 'Chill',
								value: 'chill',
							},
							{
								name: 'Documentary',
								value: 'documentary',
							},
							{
								name: 'Emotional',
								value: 'emotional',
							},
							{
								name: 'Epic',
								value: 'epic',
							},
							{
								name: 'Tension',
								value: 'tension',
							},
							{
								name: 'Upbeat',
								value: 'upbeat',
							},
						],
						default: '',
					},
					{
						displayName: 'Limit',
						name: 'limit',
						type: 'number',
						typeOptions: {
							minValue: 1,
							maxValue: 100,
						},
						default: 50,
						description: 'Max number of results to return',
					},
					{
						displayName: 'Search Query',
						name: 'q',
						type: 'string',
						default: '',
						description: 'Search music tracks by title or artist',
					},
					{
						displayName: 'Sort',
						name: 'sort',
						type: 'options',
						options: [
							{
								name: 'Newest',
								value: 'newest',
							},
							{
								name: 'Recommended',
								value: 'recommended',
							},
						],
						default: 'recommended',
					},
				],
			},

			// Video: Create / Create Quote script fields
			{
				displayName: 'Script',
				name: 'script',
				type: 'string',
				typeOptions: {
					rows: 6,
				},
				required: true,
				default: '',
				displayOptions: {
					show: {
						resource: ['video'],
						operation: ['create', 'createQuote'],
					},
				},
				description: 'Narration script to turn into a video (up to 50,000 characters)',
			},
			{
				displayName: 'Voice ID',
				name: 'voiceId',
				type: 'string',
				required: true,
				default: 'aurora',
				displayOptions: {
					show: {
						resource: ['video'],
						operation: ['create', 'createQuote'],
					},
				},
				description: 'Voice ID returned by Catalog: List Voices for the chosen language',
			},
			{
				displayName: 'Background',
				name: 'backgroundId',
				type: 'options',
				required: true,
				options: [
					{
						name: 'Archival',
						value: 'bg-2',
					},
					{
						name: 'Blueprint',
						value: 'bg-4',
					},
					{
						name: 'Ivory',
						value: 'bg-3',
					},
					{
						name: 'Midnight',
						value: 'bg-0',
					},
					{
						name: 'Noir',
						value: 'bg-1',
					},
				],
				default: 'bg-0',
				displayOptions: {
					show: {
						resource: ['video'],
						operation: ['create', 'createQuote'],
					},
				},
				description: 'Visual backdrop theme for the video',
			},
			{
				displayName: 'Language',
				name: 'language',
				type: 'string',
				required: true,
				default: 'en',
				displayOptions: {
					show: {
						resource: ['video'],
						operation: ['create', 'createQuote'],
					},
				},
				description: 'Base BCP 47 language code of the script (for example en, es, or de)',
			},
			{
				displayName: 'Subtitles',
				name: 'subtitles',
				type: 'boolean',
				required: true,
				default: true,
				displayOptions: {
					show: {
						resource: ['video'],
						operation: ['create', 'createQuote'],
					},
				},
				description: 'Whether to burn timed captions into the video',
			},
			{
				displayName: 'Background Music',
				name: 'music',
				type: 'boolean',
				required: true,
				default: true,
				displayOptions: {
					show: {
						resource: ['video'],
						operation: ['create', 'createQuote'],
					},
				},
				description: 'Whether to include background music',
			},
			{
				displayName: 'Auto Render',
				name: 'autoRender',
				type: 'boolean',
				required: true,
				default: true,
				displayOptions: {
					show: {
						resource: ['video'],
						operation: ['create', 'createFromQuote'],
					},
				},
				description:
					'Whether to render the final MP4 immediately. When off, generation stops at the editable storyboard.',
			},
			{
				displayName: 'Quote ID',
				name: 'quoteId',
				type: 'string',
				required: true,
				default: '',
				displayOptions: {
					show: {
						resource: ['video'],
						operation: ['createFromQuote'],
					},
				},
				description: 'Quote UUID returned by Video: Create Quote (valid for 15 minutes)',
			},
			{
				displayName: 'Job ID',
				name: 'jobId',
				type: 'string',
				required: true,
				default: '',
				displayOptions: {
					show: {
						resource: ['video'],
						operation: ['cancel', 'getDownloadLink', 'getStatus'],
					},
				},
				description: 'Video job UUID returned when creating or listing videos',
			},
			{
				displayName: 'Additional Fields',
				name: 'requestOptions',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: {
					show: {
						resource: ['video'],
						operation: ['cancel', 'createFromQuote'],
					},
				},
				options: [
					{
						displayName: 'Idempotency Key',
						name: 'idempotencyKey',
						type: 'string',
						default: '',
						description:
							'Optional retry key (8-200 characters). Leave blank to auto-generate a UUIDv4.',
					},
				],
			},
			{
				displayName: 'Additional Fields',
				name: 'additionalFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: {
					show: {
						resource: ['video'],
						operation: ['create', 'createQuote'],
					},
				},
				options: [
					{
						displayName: 'Accent',
						name: 'accent',
						type: 'string',
						default: '',
						description: 'Accent locale offered for the selected language (for example en-GB or pt-BR)',
					},
					{
						displayName: 'Draft Revision',
						name: 'draftRevision',
						type: 'number',
						typeOptions: {
							minValue: 1,
						},
						default: 1,
						description: 'Positive integer revision tracked between quote and job creation',
					},
					{
						displayName: 'Idempotency Key',
						name: 'idempotencyKey',
						type: 'string',
						default: '',
						description:
							'Optional retry key (8-200 chars, or 8-194 for Video: Create because -quote and -job suffixes are appended). Leave blank to auto-generate a UUIDv4.',
					},
					{
						displayName: 'Max Credits (Safety Cap)',
						name: 'maxCredits',
						type: 'number',
						typeOptions: {
							minValue: 0,
						},
						default: 0,
						description:
							'For Video: Create only. Abort before spending credits if the quoted creditsMax exceeds this value (0 disables the cap).',
					},
					{
						displayName: 'Motion Graphics',
						name: 'motionGraphics',
						type: 'boolean',
						default: true,
						description: 'Whether to enable editorial motion graphic overlays',
					},
					{
						displayName: 'Music Track ID',
						name: 'musicTrackId',
						type: 'string',
						default: '',
						description: 'Catalog music track ID from Catalog: List Music',
					},
					{
						displayName: 'Music Volume (%)',
						name: 'musicVolumePercent',
						type: 'number',
						typeOptions: {
							minValue: 0,
							maxValue: 100,
						},
						default: 15,
						description: 'Background music mix volume from 0 to 100 percent',
					},
					{
						displayName: 'Voice Tier',
						name: 'tier',
						type: 'options',
						options: [
							{
								name: 'High Quality',
								value: 'high_quality',
							},
							{
								name: 'Standard',
								value: 'standard',
							},
						],
						default: 'standard',
						description: 'Narration synthesis tier (high_quality adds a per-minute surcharge)',
					},
				],
			},
			{
				displayName: 'Draft Revision',
				name: 'draftRevision',
				type: 'number',
				required: true,
				typeOptions: {
					minValue: 1,
				},
				default: 1,
				displayOptions: {
					show: {
						resource: ['video'],
						operation: ['createFromQuote'],
					},
				},
				description: 'Must match the draftRevision used when creating the quote',
			},

			// Video: List
			{
				displayName: 'Filters',
				name: 'listFilters',
				type: 'collection',
				placeholder: 'Add Filter',
				default: {},
				displayOptions: {
					show: {
						resource: ['video'],
						operation: ['list'],
					},
				},
				options: [
					{
						displayName: 'Cursor',
						name: 'cursor',
						type: 'string',
						default: '',
						description: 'Pagination cursor from a previous response',
					},
					{
						displayName: 'Limit',
						name: 'limit',
						type: 'number',
						typeOptions: {
							minValue: 1,
							maxValue: 50,
						},
						default: 50,
						description: 'Max number of results to return',
					},
					{
						displayName: 'Status',
						name: 'status',
						type: 'options',
						options: [
							{
								name: 'Alignment',
								value: 'alignment',
							},
							{
								name: 'All',
								value: '',
							},
							{
								name: 'Cancelled',
								value: 'cancelled',
							},
							{
								name: 'Composition',
								value: 'composition',
							},
							{
								name: 'Failed',
								value: 'failed',
							},
							{
								name: 'Narration',
								value: 'narration',
							},
							{
								name: 'Planning',
								value: 'planning',
							},
							{
								name: 'Queued',
								value: 'queued',
							},
							{
								name: 'Rendering',
								value: 'rendering',
							},
							{
								name: 'Sourcing',
								value: 'sourcing',
							},
							{
								name: 'Succeeded',
								value: 'succeeded',
							},
						],
						default: '',
						description: 'Filter video jobs by status',
					},
				],
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];
		const credentials = await this.getCredentials('sceneFluxApi');
		const baseUrl = normalizeBaseUrl(credentials.baseUrl as string | undefined);

		const apiRequest = async (
			method: IHttpRequestMethods,
			path: string,
			options: {
				body?: IDataObject;
				qs?: IDataObject;
				headers?: IDataObject;
				resourceLabel?: string;
			} = {},
		): Promise<IDataObject> => {
			const requestOptions: IHttpRequestOptions = {
				method,
				url: `${baseUrl}${path}`,
				json: true,
				...(options.body ? { body: options.body } : {}),
				...(options.qs ? { qs: options.qs } : {}),
				...(options.headers ? { headers: options.headers } : {}),
			};
			try {
				const response = await this.helpers.httpRequestWithAuthentication.call(
					this,
					'sceneFluxApi',
					requestOptions,
				);
				return toDataObject(response);
			} catch (error) {
				const details = formatApiError(error, options.resourceLabel);
				throw new NodeApiError(
					this.getNode(),
					{
						message: details.message,
						...(details.status !== undefined ? { httpCode: String(details.status) } : {}),
					},
					{
						message: details.message,
						...(details.code ? { description: `Code: ${details.code}` } : {}),
					},
				);
			}
		};

		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;
				let responseData: IDataObject;

				if (resource === 'account') {
					if (operation === 'getSession') {
						responseData = await apiRequest('GET', '/v1/session', {
							resourceLabel: 'Account',
						});
					} else if (operation === 'getCreditLots') {
						responseData = await apiRequest('GET', '/v1/credits/lots', {
							resourceLabel: 'Credit lots',
						});
					} else if (operation === 'getUsage') {
						responseData = await apiRequest('GET', '/v1/usage', {
							resourceLabel: 'Usage',
						});
					} else {
						throw new NodeOperationError(this.getNode(), `Unsupported account operation: ${operation}`, {
							itemIndex: i,
						});
					}
				} else if (resource === 'catalog') {
					if (operation === 'getCatalog') {
						const catalogOptions = this.getNodeParameter('catalogOptions', i, {}) as IDataObject;
						const includeFullLists = catalogOptions.includeFullLists === true;
						const catalog = await apiRequest('GET', '/v1/catalog', {
							resourceLabel: 'Catalog',
						});
						if (includeFullLists) {
							responseData = catalog;
						} else {
							const { voices, tracks, ...rest } = catalog;
							responseData = {
								...rest,
								voiceCount: Array.isArray(voices) ? voices.length : null,
								trackCount: Array.isArray(tracks) ? tracks.length : null,
							};
						}
					} else if (operation === 'listLanguages') {
						responseData = await apiRequest('GET', '/v1/catalog/languages', {
							resourceLabel: 'Languages',
						});
					} else if (operation === 'listVoices') {
						const voiceLanguage = (this.getNodeParameter('voiceLanguage', i) as string).trim();
						if (!voiceLanguage) {
							throw new NodeOperationError(this.getNode(), 'Language is required.', {
								itemIndex: i,
							});
						}
						const filters = this.getNodeParameter('voiceFilters', i, {}) as IDataObject;
						responseData = await apiRequest('GET', '/v1/catalog/voices', {
							qs: cleanQuery({ language: voiceLanguage, ...filters }),
							resourceLabel: 'Voices',
						});
					} else if (operation === 'listMusic') {
						const filters = this.getNodeParameter('musicFilters', i, {}) as IDataObject;
						responseData = await apiRequest('GET', '/v1/catalog/music', {
							qs: cleanQuery(filters),
							resourceLabel: 'Music',
						});
					} else {
						throw new NodeOperationError(this.getNode(), `Unsupported catalog operation: ${operation}`, {
							itemIndex: i,
						});
					}
				} else if (resource === 'video') {
					if (operation === 'create' || operation === 'createQuote') {
						const script = this.getNodeParameter('script', i) as string;
						const voiceId = this.getNodeParameter('voiceId', i) as string;
						const backgroundId = this.getNodeParameter('backgroundId', i) as string;
						const language = this.getNodeParameter('language', i, 'en') as string;
						const subtitles = this.getNodeParameter('subtitles', i, true) as boolean;
						const music = this.getNodeParameter('music', i, true) as boolean;
						const additionalFields = this.getNodeParameter('additionalFields', i, {}) as IDataObject;
						const rawKey =
							typeof additionalFields.idempotencyKey === 'string'
								? additionalFields.idempotencyKey
								: '';
						const draftRevision =
							typeof additionalFields.draftRevision === 'number'
								? additionalFields.draftRevision
								: 1;

						const quoteBody = buildScriptQuoteBody({
							script,
							voiceId,
							backgroundId,
							subtitles,
							music,
							draftRevision,
							language,
							accent: additionalFields.accent as string | undefined,
							tier: additionalFields.tier as string | undefined,
							motionGraphics: additionalFields.motionGraphics as boolean | undefined,
							musicTrackId: additionalFields.musicTrackId as string | undefined,
							musicVolumePercent: additionalFields.musicVolumePercent as number | undefined,
						});

						const quoteKey = resolveIdempotencyKey(rawKey, operation === 'create' ? '-quote' : '');
						const quote = await apiRequest('POST', '/v1/quotes', {
							body: quoteBody,
							headers: { 'Idempotency-Key': quoteKey },
							resourceLabel: 'Quote',
						});

						if (operation === 'createQuote') {
							responseData = quote;
						} else {
							const maxCredits =
								typeof additionalFields.maxCredits === 'number' ? additionalFields.maxCredits : 0;
							const creditsMax = typeof quote.creditsMax === 'number' ? quote.creditsMax : 0;
							if (maxCredits > 0 && creditsMax > maxCredits) {
								throw new NodeOperationError(
									this.getNode(),
									`Quoted creditsMax (${creditsMax}) exceeds the configured safety cap (${maxCredits}). No job was started and no credits were held.`,
									{ itemIndex: i },
								);
							}
							const quoteId = typeof quote.id === 'string' ? quote.id.trim() : '';
							if (!quoteId) {
								throw new NodeOperationError(
									this.getNode(),
									'SceneFlux quote response did not include a quote ID.',
									{ itemIndex: i },
								);
							}
							const autoRender = this.getNodeParameter('autoRender', i, true) as boolean;
							const jobKey = resolveIdempotencyKey(rawKey || quoteKey.replace(/-quote$/, ''), '-job');
							const job = await apiRequest('POST', '/v1/jobs', {
								body: {
									quoteId,
									draftRevision,
									autoRender,
								},
								headers: { 'Idempotency-Key': jobKey },
								resourceLabel: 'Job',
							});
							responseData = { ...job, quote };
						}
					} else if (operation === 'createFromQuote') {
						const quoteId = (this.getNodeParameter('quoteId', i) as string).trim();
						if (!quoteId) {
							throw new NodeOperationError(this.getNode(), 'Quote ID is required.', {
								itemIndex: i,
							});
						}
						const draftRevision = this.getNodeParameter('draftRevision', i, 1) as number;
						const autoRender = this.getNodeParameter('autoRender', i, true) as boolean;
						const requestOptions = this.getNodeParameter('requestOptions', i, {}) as IDataObject;
						const rawKey =
							typeof requestOptions.idempotencyKey === 'string'
								? requestOptions.idempotencyKey
								: '';
						const key = resolveIdempotencyKey(rawKey);
						responseData = await apiRequest('POST', '/v1/jobs', {
							body: { quoteId, draftRevision, autoRender },
							headers: { 'Idempotency-Key': key },
							resourceLabel: 'Job',
						});
					} else if (operation === 'getStatus') {
						const jobId = (this.getNodeParameter('jobId', i) as string).trim();
						if (!jobId) {
							throw new NodeOperationError(this.getNode(), 'Job ID is required.', {
								itemIndex: i,
							});
						}
						responseData = await apiRequest('GET', `/v1/jobs/${encodeURIComponent(jobId)}`, {
							resourceLabel: 'Job',
						});
					} else if (operation === 'getDownloadLink') {
						const jobId = (this.getNodeParameter('jobId', i) as string).trim();
						if (!jobId) {
							throw new NodeOperationError(this.getNode(), 'Job ID is required.', {
								itemIndex: i,
							});
						}
						const response = (await this.helpers.httpRequestWithAuthentication.call(
							this,
							'sceneFluxApi',
							{
								method: 'GET',
								url: `${baseUrl}/v1/jobs/${encodeURIComponent(jobId)}/video`,
								qs: { download: '1' },
								disableFollowRedirect: true,
								ignoreHttpStatusErrors: true,
								returnFullResponse: true,
								json: true,
							},
						)) as {
							statusCode?: number;
							headers?: Record<string, unknown>;
							body?: unknown;
						};

						const statusCode = response.statusCode ?? 0;
						const location = extractHeaderValue(response.headers, 'location');
						if (statusCode === 302 && location) {
							responseData = {
								jobId,
								url: location,
								expiresAt: linkExpiryFromPresignedUrl(location),
							};
						} else {
							const details = formatApiError(
								{
									statusCode,
									response: { status: statusCode, data: response.body, headers: response.headers },
								},
								'Video',
							);
							throw new NodeApiError(
								this.getNode(),
								{
									message: details.message,
									httpCode: String(statusCode),
								},
								{
									message: details.message,
									...(details.code ? { description: `Code: ${details.code}` } : {}),
								},
							);
						}
					} else if (operation === 'list') {
						const filters = this.getNodeParameter('listFilters', i, {}) as IDataObject;
						responseData = await apiRequest('GET', '/v1/jobs', {
							qs: cleanQuery(filters),
							resourceLabel: 'Jobs',
						});
					} else if (operation === 'cancel') {
						const jobId = (this.getNodeParameter('jobId', i) as string).trim();
						if (!jobId) {
							throw new NodeOperationError(this.getNode(), 'Job ID is required.', {
								itemIndex: i,
							});
						}
						const requestOptions = this.getNodeParameter('requestOptions', i, {}) as IDataObject;
						const rawKey =
							typeof requestOptions.idempotencyKey === 'string'
								? requestOptions.idempotencyKey
								: '';
						const key = resolveIdempotencyKey(rawKey);
						responseData = await apiRequest(
							'POST',
							`/v1/jobs/${encodeURIComponent(jobId)}/cancel`,
							{
								body: {},
								headers: { 'Idempotency-Key': key },
								resourceLabel: 'Job',
							},
						);
					} else {
						throw new NodeOperationError(this.getNode(), `Unsupported video operation: ${operation}`, {
							itemIndex: i,
						});
					}
				} else {
					throw new NodeOperationError(this.getNode(), `Unsupported resource: ${resource}`, {
						itemIndex: i,
					});
				}

				returnData.push({
					json: responseData,
					pairedItem: { item: i },
				});
			} catch (error) {
				if (this.continueOnFail()) {
					const message = error instanceof Error ? error.message : 'Unexpected SceneFlux error.';
					returnData.push({
						json: { error: message },
						pairedItem: { item: i },
					});
					continue;
				}
				if (error instanceof NodeApiError) {
					throw new NodeApiError(
						this.getNode(),
						{
							message: error.message,
							...(error.httpCode ? { httpCode: error.httpCode } : {}),
						},
						{
							message: error.message,
							...(error.description ? { description: error.description } : {}),
						},
					);
				}
				if (error instanceof NodeOperationError) {
					throw new NodeOperationError(this.getNode(), error.message, {
						itemIndex: i,
						...(error.description ? { description: error.description } : {}),
					});
				}
				throw new NodeOperationError(
					this.getNode(),
					error instanceof Error ? error.message : 'Unexpected SceneFlux error.',
					{ itemIndex: i },
				);
			}
		}

		return [returnData];
	}
}
