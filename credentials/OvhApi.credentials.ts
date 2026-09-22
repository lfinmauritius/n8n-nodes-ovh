import type {
	ICredentialDataDecryptedObject,
	ICredentialTestRequest,
	ICredentialType,
	IHttpRequestOptions,
	INodeProperties,
} from 'n8n-workflow';
import { createHash } from 'crypto';

/**
 * OVH rejects any request whose `X-Ovh-Timestamp` is too far from its own clock
 * with `400 QUERY_TIME_OUT` ("Query out of time"). Container clocks routinely
 * drift by more than the tolerated window, so the offset between the local
 * clock and the API clock is measured once per endpoint and reused for a while.
 */
const clockOffsets = new Map<string, { offset: number; expiresAt: number }>();

const CLOCK_OFFSET_TTL_MS = 5 * 60 * 1000;

async function getClockOffset(endpoint: string): Promise<number> {
	const cached = clockOffsets.get(endpoint);
	if (cached !== undefined && cached.expiresAt > Date.now()) {
		return cached.offset;
	}

	let offset = cached?.offset ?? 0;

	try {
		const response = await fetch(`${endpoint}/auth/time`);
		if (response.ok) {
			const serverTime = Number((await response.text()).trim());
			if (Number.isFinite(serverTime) && serverTime > 0) {
				offset = serverTime - Math.round(Date.now() / 1000);
			}
		}
	} catch {
		// The endpoint is unreachable right now. Signing with the local clock is
		// still worth attempting, and the request itself will report the failure.
	}

	clockOffsets.set(endpoint, { offset, expiresAt: Date.now() + CLOCK_OFFSET_TTL_MS });

	return offset;
}

/**
 * Serialises a query object the exact same way it is appended to the signed
 * URL, so the signature always covers the URL that is actually sent.
 */
function buildQueryString(qs: Record<string, unknown>): string {
	return Object.keys(qs)
		.filter((key) => qs[key] !== undefined && qs[key] !== null && qs[key] !== '')
		.map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(String(qs[key]))}`)
		.join('&');
}

export class OvhApi implements ICredentialType {
	name = 'ovhApi';

	displayName = 'OVH API';

	documentationUrl = 'https://api.ovh.com/console/';

	icon = { light: 'file:ovh.svg', dark: 'file:ovh.dark.svg' } as const;

	properties: INodeProperties[] = [
		{
			displayName: 'Endpoint',
			name: 'endpoint',
			type: 'options',
			options: [
				{
					name: 'Kimsufi Canada',
					value: 'https://ca.api.kimsufi.com/1.0',
				},
				{
					name: 'Kimsufi Europe',
					value: 'https://eu.api.kimsufi.com/1.0',
				},
				{
					name: 'OVH Canada',
					value: 'https://ca.api.ovh.com/1.0',
				},
				{
					name: 'OVH Europe',
					value: 'https://eu.api.ovh.com/1.0',
				},
				{
					name: 'OVH US',
					value: 'https://api.us.ovhcloud.com/1.0',
				},
				{
					name: 'So You Start Canada',
					value: 'https://ca.api.soyoustart.com/1.0',
				},
				{
					name: 'So You Start Europe',
					value: 'https://eu.api.soyoustart.com/1.0',
				},
			],
			default: 'https://eu.api.ovh.com/1.0',
			description: 'The OVH API endpoint to use',
		},
		{
			displayName: 'Application Key',
			name: 'applicationKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			description: 'Your OVH application key',
			required: true,
		},
		{
			displayName: 'Application Secret',
			name: 'applicationSecret',
			type: 'string',
			typeOptions: {
				password: true,
			},
			default: '',
			description: 'Your OVH application secret',
			required: true,
		},
		{
			displayName: 'Consumer Key',
			name: 'consumerKey',
			type: 'string',
			typeOptions: {
				password: true,
			},
			default: '',
			description: 'Your OVH consumer key',
			required: true,
		},
	];

	/**
	 * Signs the request with the OVH v1 scheme:
	 * `$1$` + sha1(applicationSecret+consumerKey+METHOD+FULL_URL+BODY+TIMESTAMP).
	 *
	 * The signature has to cover the exact URL and body bytes that reach OVH, so
	 * the query string is folded into the URL and the body is serialised here
	 * rather than left to the HTTP layer.
	 */
	async authenticate(
		credentials: ICredentialDataDecryptedObject,
		requestOptions: IHttpRequestOptions,
	): Promise<IHttpRequestOptions> {
		const endpoint = (credentials.endpoint as string).replace(/\/+$/, '');
		const base = (requestOptions.baseURL ?? endpoint).replace(/\/+$/, '');

		let url = requestOptions.url ?? '';
		if (!/^https?:\/\//i.test(url)) {
			url = `${base}${url.startsWith('/') ? '' : '/'}${url}`;
		}

		if (requestOptions.qs !== undefined) {
			const queryString = buildQueryString(requestOptions.qs as Record<string, unknown>);
			if (queryString !== '') {
				url += `${url.includes('?') ? '&' : '?'}${queryString}`;
			}
			requestOptions.qs = undefined;
		}

		requestOptions.baseURL = undefined;
		requestOptions.url = url;

		const method = (requestOptions.method ?? 'GET').toUpperCase();

		let bodyForSignature = '';
		if (method !== 'GET' && method !== 'DELETE' && requestOptions.body !== undefined) {
			bodyForSignature =
				typeof requestOptions.body === 'string'
					? requestOptions.body
					: JSON.stringify(requestOptions.body);

			if (bodyForSignature === '{}') {
				bodyForSignature = '';
				requestOptions.body = undefined;
			} else {
				requestOptions.body = bodyForSignature;
			}
		} else if (method === 'GET' || method === 'DELETE') {
			requestOptions.body = undefined;
		}

		const timestamp = Math.round(Date.now() / 1000) + (await getClockOffset(endpoint));

		const signature =
			'$1$' +
			createHash('sha1')
				.update(
					[
						credentials.applicationSecret as string,
						credentials.consumerKey as string,
						method,
						url,
						bodyForSignature,
						timestamp,
					].join('+'),
				)
				.digest('hex');

		requestOptions.headers = {
			...requestOptions.headers,
			'X-Ovh-Application': credentials.applicationKey as string,
			'X-Ovh-Consumer': credentials.consumerKey as string,
			'X-Ovh-Timestamp': timestamp.toString(),
			'X-Ovh-Signature': signature,
			...(bodyForSignature === '' ? {} : { 'Content-Type': 'application/json' }),
		};

		return requestOptions;
	}

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.endpoint}}',
			url: '/me',
			method: 'GET',
		},
	};
}
