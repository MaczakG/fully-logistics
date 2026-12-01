// The egress function: the app's function runs in a VPC that reaches the internet over IPv6 only
// (no NAT gateway, which would cost by the hour), so it asks this one, outside any VPC, to make its
// outbound HTTP calls (couriers, invoicing, webshops, address search). Only the app's role may
// invoke it. In:  { url, method, headers: [[name, value]], body (base64) | null, redirect }
//            Out: { status, statusText, headers: [[name, value]], body (base64) } or { error }
export const handler = async (event) => {
  try {
    const res = await fetch(event.url, {
      method: event.method || 'GET',
      headers: event.headers || [],
      body: event.body == null ? undefined : Buffer.from(event.body, 'base64'),
      redirect: event.redirect || 'follow',
      signal: AbortSignal.timeout(25_000),
    });
    const headers = [...res.headers].filter(([k]) => !['content-encoding', 'content-length', 'transfer-encoding'].includes(k));
    const body = Buffer.from(await res.arrayBuffer());
    return { status: res.status, statusText: res.statusText, headers, body: body.length ? body.toString('base64') : null };
  } catch (err) {
    return { error: `${err.name}: ${err.message}${err.cause ? ` (${err.cause.code || err.cause.message})` : ''}` };
  }
};
