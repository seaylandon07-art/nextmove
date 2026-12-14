/* Page-view and time-on-page counter, shared by nextmove.gg, autogatetogate.com and silentgambit.net.
   One ping when the page opens, one with the time it was on screen when it's hidden or closed.
   No cookies, nothing saved in the browser, and the server never stores IP addresses. */
(function () {
  try {
    var END = 'https://nextmove.gg/api/pv';
    if (navigator.webdriver || /bot|crawl|spider|headless/i.test(navigator.userAgent || '')) return;
    var a = new Uint8Array(12); crypto.getRandomValues(a);
    var id = Array.prototype.map.call(a, function (b) { return (b < 16 ? '0' : '') + b.toString(16); }).join('');
    var send = function (o) {
      o.id = id; var body = JSON.stringify(o);
      try { if (navigator.sendBeacon && navigator.sendBeacon(END, body)) return; } catch (e) { }
      try { fetch(END, { method: 'POST', body: body, keepalive: true, mode: 'no-cors', credentials: 'omit' }).catch(function () { }); } catch (e) { }
    };
    var q = new URLSearchParams(location.search);
    send({ e: 's', p: location.pathname, r: document.referrer, u: q.get('utm_source') || q.get('ref') || '', c: q.get('utm_campaign') || '' });
    var shown = 0, since = document.visibilityState === 'hidden' ? 0 : Date.now();
    var flush = function () { if (since) { shown += Date.now() - since; since = 0; } if (shown > 0) send({ e: 'e', d: shown }); };
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') flush(); else if (!since) since = Date.now(); });
    addEventListener('pagehide', flush);
    // progress pings while the page is on screen, so the time still counts if the last ping is lost (a crash, a killed tab)
    var beats = [15e3, 15e3, 30e3], tick = function () {
      setTimeout(function () { if (since) { var now = Date.now(); shown += now - since; since = now; send({ e: 'e', d: shown }); } tick(); }, beats.length ? beats.shift() : 120e3);
    };
    tick();
  } catch (e) { }
})();
