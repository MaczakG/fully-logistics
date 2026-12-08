// Live data: every open page shows the database as it is now. The browsers keep an event stream
// open (GET /api/live, server-sent events) and hear when the database changed; they then fetch
// what they show again through the usual API (and its permission checks). The stream carries only
// the fact of a change, never data.
//
//   const live = createLive({ authorize })   authorize(request) -> true while the session is valid
//   live.open(req, res, request)             the stream of one browser tab
//   live.changed(tab)                        a write happened (tab: the browser tab that made it)
//   live.close()                             ends every stream (shutdown)
//
// Changes within `delay` ms go out as one event. A tab that made every change of an event hears
// it with own: true (it already shows the result of its own action).

const TAB = /^[a-z0-9]{1,40}$/i;
export const tabOf = (value) => (value && TAB.test(value) ? value : '');

export function createLive({ authorize, delay = 250, heartbeat = 25_000, recheck = 300_000 } = {}) {
  const clients = new Set();
  let version = 0;
  let origins = null;
  let timer = null;

  function flush() {
    timer = null;
    const from = origins;
    origins = null;
    for (const c of clients) c.send('change', { v: version, own: !!c.tab && from.size === 1 && from.has(c.tab) });
  }

  return {
    get size() { return clients.size; },
    get version() { return version; },

    changed(tab = '') {
      version += 1;
      if (!origins) origins = new Set();
      origins.add(tabOf(tab));
      if (!timer) {
        timer = setTimeout(flush, delay);
        timer.unref?.();
      }
    },

    async open(req, res, request) {
      if (!(await authorize(request))) {
        res.writeHead(401, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ error: { code: 'unauthorized', message: 'Jelentkezz be.' } }));
        return;
      }
      // no-transform: the proxy (Caddy encode) leaves the stream uncompressed and unbuffered
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        'x-accel-buffering': 'no',
        connection: 'keep-alive',
      });
      req.socket.setTimeout?.(0);
      req.socket.setNoDelay?.(true);
      const write = (text) => { if (!res.writableEnded) res.write(text); };
      const client = {
        tab: tabOf(new URL(request.url).searchParams.get('tab')),
        send: (event, data) => write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
        end: () => { if (!res.writableEnded) res.end(); },
      };
      clients.add(client);
      write(`retry: 5000\nevent: hello\ndata: ${JSON.stringify({ v: version })}\n\n`);
      const beat = setInterval(() => write(': ping\n\n'), heartbeat);
      // A logged out or disabled user stops hearing changes.
      const check = setInterval(async () => {
        try { if (!(await authorize(request))) client.end(); } catch { client.end(); }
      }, recheck);
      beat.unref?.();
      check.unref?.();
      res.on('close', () => {
        clearInterval(beat);
        clearInterval(check);
        clients.delete(client);
      });
    },

    close() {
      clearTimeout(timer);
      timer = null;
      for (const c of clients) c.end();
      clients.clear();
    },
  };
}
