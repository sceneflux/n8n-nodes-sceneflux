import type {
	IAuthenticateGeneric,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
	Icon,
} from 'n8n-workflow';

export class SceneFluxApi implements ICredentialType {
	name = 'sceneFluxApi';

	displayName = 'SceneFlux API';

	icon: Icon = { light: 'file:sceneflux.svg', dark: 'file:sceneflux.dark.svg' };

	documentationUrl = 'https://sceneflux.ai/developers';

	properties: INodeProperties[] = [
		{
			displayName: 'Base URL',
			name: 'baseUrl',
			type: 'string',
			default: 'https://sceneflux.ai',
			required: true,
			description:
				'SceneFlux origin URL (for example https://sceneflux.ai). Trailing slashes and /v1 suffixes are stripped automatically.',
		},
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			description:
				'Scoped API key created in SceneFlux Studio under Developers (starts with sf_).',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.baseUrl.replace(/\\/+$/, "").replace(/\\/v1$/i, "")}}',
			url: '/v1/session',
			method: 'GET',
		},
	};
}
