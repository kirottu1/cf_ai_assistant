import { Hono } from 'hono';

const app = new Hono();

const indexHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>CF AI Personal Assistant</title>
  <style>
    :root { color-scheme: light dark; }
    body { font-family: system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif; margin: 0; display: grid; grid-template-rows: auto 1fr auto; height: 100vh; background: #fafafa; }
    @media (prefers-color-scheme: dark) { body { background: #111; } }
    header { padding: 12px 16px; border-bottom: 1px solid #ccc4; }
    main { padding: 12px 16px; overflow: auto; }
    footer { padding: 12px; border-top: 1px solid #ccc4; }
    .row { display: grid; grid-template-columns: 1fr auto; gap: 8px; }
    .bubble { max-width: 72ch; padding: 10px 12px; border-radius: 12px; margin: 8px 0; line-height: 1.35; }
    .me { background: #2276ff; color: #fff; margin-left: auto; }         /* you */
    .ai { background: #f1f3f5; color: #111; }                             /* assistant */
    @media (prefers-color-scheme: dark) { .ai { background: #1e293b; color: #e5e7eb; } }
    .sys { background: #fff7cc; color: #111; border: 1px solid #f1e4a0; }
    a.button { display: inline-block; padding: 6px 10px; border-radius: 8px; border: 1px solid #8886; text-decoration: none; }
    #oauthNotice { display: none; margin-top: 6px; }
    .small { font-size: 12px; opacity: 0.85; }
    input#input { padding: 10px; border-radius: 8px; border: 1px solid #ccc7; background: #fff; color: #111; }
    button#send { padding: 10px 14px; border-radius: 8px; border: 1px solid #ccc7; background: #111; color: #fff; cursor: pointer; }
    button#send:hover { filter: brightness(1.1); }

  </style>
</head>
<body>
  <header>
    <strong>CF AI Personal Assistant</strong>
    <div class="small">Chat with your agent, connect Google, create events, take notes, and search docs.</div>
  </header>

  <main id="messages"></main>

  <footer>
    <div class="row">
      <input id="input" placeholder="Type a message, e.g., Create a 30 minute meeting tomorrow at 3pm" />
      <button id="send">Send</button>
    </div>
    <div id="oauthNotice" class="small">
      Not connected. Click the OAuth link above to continue.
    </div>
  </footer>

  <script type="module" src="/app.js"></script>
</body>
</html>`;

const appJs = `const messagesEl = document.getElementById('messages');
const inputEl = document.getElementById('input');
const sendBtn = document.getElementById('send');
const oauthNoticeEl = document.getElementById('oauthNotice');

// Persist a session id in localStorage so the Durable Object keeps our memory
const sessionId = localStorage.getItem('cfai_session') || crypto.randomUUID();
localStorage.setItem('cfai_session', sessionId);

function addMsg(text, role = 'ai') {
  const div = document.createElement('div');
  div.className = \`bubble \${role === 'user' ? 'me' : role === 'sys' ? 'sys' : 'ai'}\`;
  div.innerHTML = text;
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

async function send() {
  const text = inputEl.value.trim();
  if (!text) return;
  inputEl.value = '';
  addMsg(escapeHtml(text), 'user');

  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: text, sessionId })
    });

    if (!res.ok) {
      addMsg('Error from API. Check the Worker logs.', 'sys');
      return;
    }

    const data = await res.json();
    const out = renderAgentResponse(data);
    addMsg(out, 'ai');

    if (out.includes('oauth-link')) {
      oauthNoticeEl.style.display = 'block';
    } else {
      oauthNoticeEl.style.display = 'none';
    }
  } catch (e) {
    addMsg('Network error. Is the Worker deployed?', 'sys');
  }
}

function renderAgentResponse(resp) {
  let html = '';
  try {
    if (resp.text) html += \`<div>\${escapeHtml(resp.text)}</div>\`;
    if (Array.isArray(resp.tools)) {
      for (const t of resp.tools) {
        if (t.name && t.name.includes('calendar') && t.result && t.result.url) {
          html += \`<div>Connect account: <a class="button oauth-link" href="\${t.result.url}" target="_blank" rel="noopener">Open OAuth</a></div>\`;
        }
        if (t.name && t.name.includes('calendar') && t.result && t.result.event) {
          const e = t.result.event;
          const title = e.summary || e.subject || 'Event';
          const start = e.start?.dateTime || e.start?.dateTimeRaw || e.start || '';
          const end = e.end?.dateTime || e.end?.dateTimeRaw || e.end || '';
          html += \`<div><strong>\${escapeHtml(title)}</strong><br><span class="small">\${escapeHtml(start)} → \${escapeHtml(end)}</span></div>\`;
        }
        if (t.name === 'notes' && t.result && t.result.notes) {
          html += \`<div><strong>Notes</strong><ul>\${t.result.notes.map(n => \`<li>\${escapeHtml(n.title)} <span class="small">(\${escapeHtml(n.created_at)})</span></li>\`).join('')}</ul></div>\`;
        }
        if (t.name === 'rag_search' && t.result && t.result.chunks) {
          html += \`<div><strong>Results</strong><ul>\${t.result.chunks.map(c => \`<li>\${escapeHtml(c.metadata?.text?.slice(0, 180) || '')}</li>\`).join('')}</ul></div>\`;
        }
      }
    }
  } catch {
    html += \`<div>\${escapeHtml(JSON.stringify(resp))}</div>\`;
  }
  return html;
}

sendBtn.addEventListener('click', send);
inputEl.addEventListener('keydown', e => {
  if (e.key === 'Enter') send();
});

function escapeHtml(s) {
  return s.replace(/[&<>\"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;', "'": '&#39;'
  }[ch]));
}

addMsg('Hi, I am your Cloudflare Agents assistant. Try: "Connect Google", then "Create a meeting tomorrow 3pm for 30 minutes".', 'sys');`;

app.get('/', c => c.html(indexHtml));
app.get('/app.js', c => c.body(appJs, 200, { 'content-type': 'application/javascript; charset=utf-8' }));

app.get('/favicon.ico', c => new Response(null, { status: 204 }));

export default app;
