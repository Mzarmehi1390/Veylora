/**
 * Builds the HTML document that is injected into a webview iframe.
 *
 * The extension-authored HTML is preserved, but two things are adjusted:
 *  1. `acquireVsCodeApi` and the host message bridge are injected so extension
 *     scripts can talk to the extension host exactly as they do in VS Code.
 *  2. Meta CSP tags are removed and replaced with a policy that still allows the
 *     extension's own assets (served from `veylora-webview:`). Webview content is
 *     local, user-installed extension code, which is the same trust boundary
 *     VS Code uses for webviews.
 */
const BRIDGE = `
<script>
(function () {
  var state;
  try { state = JSON.parse(sessionStorage.getItem('__veylora_webview_state') || 'null') || undefined; } catch (error) { state = undefined; }
  window.acquireVsCodeApi = function () {
    return {
      postMessage: function (message) {
        try { parent.postMessage({ __veyloraWebview: true, message: message }, '*'); } catch (error) {}
      },
      getState: function () { return state; },
      setState: function (value) {
        state = value;
        try { sessionStorage.setItem('__veylora_webview_state', JSON.stringify(value)); } catch (error) {}
        return value;
      }
    };
  };
  window.addEventListener('message', function (event) {
    var data = event.data;
    if (!data || data.__veyloraWebviewHost !== true) return;
    window.dispatchEvent(new MessageEvent('message', { data: data.message }));
  });
  window.__veyloraHostBridgeReady = true;
})();
</script>
`

const CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob: https: http: veylora-webview:; img-src 'self' data: blob: https: http: veylora-webview:; style-src 'self' 'unsafe-inline' data: https: http: veylora-webview:; font-src 'self' data: https: http: veylora-webview:; script-src 'unsafe-inline' 'unsafe-eval' https: http: veylora-webview: data: blob:; connect-src *; media-src * data: blob:;">`

export function buildWebviewDocument(html: string): string {
  const cleaned = String(html ?? '').replace(
    /<meta[^>]+http-equiv\s*=\s*["']?Content-Security-Policy["']?[^>]*>/gi,
    '',
  )
  const headInjection = `${CSP}\n${BRIDGE}`
  if (/<head[^>]*>/i.test(cleaned)) {
    return cleaned.replace(/<head[^>]*>/i, (match) => `${match}\n${headInjection}`)
  }
  if (/<html[^>]*>/i.test(cleaned)) {
    return cleaned.replace(/<html[^>]*>/i, (match) => `${match}\n<head>${headInjection}</head>`)
  }
  return `<!DOCTYPE html><html><head>${headInjection}</head><body>${cleaned}</body></html>`
}
