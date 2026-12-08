// Keep the browser's real host/origin (including cross-origin iframes), while
// sending this test server's traffic to loopback. A system proxy resolves hosts
// itself, so Chromium --host-resolver-rules alone cannot isolate these requests.
export async function routeLocalHost(context, hostname, port) {
  await context.route(url => url.protocol === 'http:' && url.hostname === hostname && url.port === String(port), async route => {
    const url = new URL(route.request().url());
    const host = url.host;
    url.hostname = '127.0.0.1';
    const response = await route.fetch({ url: url.href, headers: { ...route.request().headers(), host }, maxRedirects: 0 });
    await route.fulfill({ response });
  });
}
