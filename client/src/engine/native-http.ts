import { CapacitorHttp } from "@capacitor/core";

/**
 * fetch over Android's native HTTP stack (CapacitorHttp): Groww's API only allows groww.in as a browser
 * origin, native requests have no origin. Used for Groww calls only; Firestore keeps the WebView's own.
 */
export const nativeFetch: typeof fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const headers: Record<string, string> = {};
  new Headers(init?.headers).forEach((value, key) => { headers[key] = value; });
  let data: unknown;
  if (init?.body !== undefined && init.body !== null) {
    const text = String(init.body);
    try { data = JSON.parse(text); } catch { data = text; }
  }
  const response = await CapacitorHttp.request({
    url, method: init?.method ?? "GET", headers, data,
    responseType: /\.csv(\?|$)/.test(url) ? "text" : "json",
    connectTimeout: 15_000, readTimeout: 30_000,
  });
  const body = response.data === undefined || response.data === null ? "" : typeof response.data === "string" ? response.data : JSON.stringify(response.data);
  const responseHeaders = new Headers();
  for (const [key, value] of Object.entries(response.headers ?? {})) { try { responseHeaders.set(key, String(value)); } catch { /* skip invalid header */ } }
  const noBody = [101, 204, 205, 304].includes(response.status);
  return new Response(noBody ? null : body, { status: response.status, headers: responseHeaders });
};
