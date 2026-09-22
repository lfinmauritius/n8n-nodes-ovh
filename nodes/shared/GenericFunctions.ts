import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
} from 'n8n-workflow';

export type OvhContext = IExecuteFunctions | ILoadOptionsFunctions;

/**
 * Calls the OVH API. Signing, clock-drift correction and the endpoint prefix are
 * handled by the `ovhApi` credential, so callers only pass the API path.
 *
 * Query parameters are merged into the path before signing, so `path` may
 * already contain a query string.
 */
export async function ovhApiRequest(
	context: OvhContext,
	method: IHttpRequestMethods,
	path: string,
	body?: IDataObject,
	qs?: IDataObject,
): Promise<any> {
	const options: IHttpRequestOptions = {
		method,
		url: path,
		json: true,
	};

	if (body !== undefined && Object.keys(body).length > 0) {
		options.body = body;
	}

	if (qs !== undefined && Object.keys(qs).length > 0) {
		options.qs = qs;
	}

	return await context.helpers.httpRequestWithAuthentication.call(context, 'ovhApi', options);
}

/**
 * Downloads a file from a pre-signed OVH URL (for example the `pdfUrl` of an
 * invoice). Those URLs carry their own token, so they must not be signed again.
 */
export async function ovhDownload(context: OvhContext, url: string): Promise<Buffer> {
	const response = await context.helpers.httpRequest({
		method: 'GET',
		url,
		encoding: 'arraybuffer',
		json: false,
	});

	return Buffer.from(response as ArrayBuffer);
}
