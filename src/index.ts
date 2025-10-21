import { Hono } from "hono";
import pages from "./ui/pagesWorker";
import PersonalAssistant from "./agent";
import { getAgentByName, AgentNamespace } from "agents";
import {
  buildGoogleAuthUrl,
  handleGoogleCallback,
  getTokenFromDb
} from "./util/oauth";


export { default as PersonalAssistant } from "./agent";

interface Env {
  AI: {
    run: (
      model: string,
      payload: {
        messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
        max_tokens?: number;
      }
    ) => Promise<{ response?: string }>;
  };
  DB: D1Database;
  RAG_INDEX: any;
  OAUTH_REDIRECT_PATH: string;
  OAUTH_PROVIDER_SCOPES_GOOGLE: string;
  PersonalAssistant: AgentNamespace<PersonalAssistant>;
}


async function createEventReal(c: any, sessionId: string, title: string, when: string, durationMin: number) {
  const token = await getTokenFromDb(c.env.DB, sessionId, "google", c.env);
  if (!token) return c.json({ text: 'Not connected to Google. Say "Connect Google" first.' });

  const [date, time] = when.split(" ");
  if (!date || !time) {
    return c.json({ text: 'Use "YYYY-MM-DD HH:mm", e.g. 2025-10-27 18:00.' });
  }

  const start = new Date(`${date}T${time}:00`);
  const end = new Date(start.getTime() + (durationMin || 60) * 60000);

  const bodyJson = {
    summary: title,
    start: { dateTime: start.toISOString(), timeZone: "Europe/London" },
    end:   { dateTime: end.toISOString(),   timeZone: "Europe/London" }
  };

  const res = await fetch("https://www.googleapis.com/calendar/v3/calendars/primary/events", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token.accessToken}`,
      "content-type": "application/json"
    },
    body: JSON.stringify(bodyJson)
  });

  const data = await res.json();
  if (!res.ok) {
    return c.json({
      text: `Google API error: ${res.status}`,
      tools: [{ name: "google_calendar", result: { error: data, sent: bodyJson } }]
    });
  }
  return c.json({
    text: `Created: ${data.summary}`,
    tools: [{ name: "google_calendar", result: { event: data } }]
  });
}


function parseMeetingFrom(text: string): { when?: string; durationMin?: number; title?: string } {
  const msg = text.trim();
  const lower = msg.toLowerCase();

  if (!/\bmeeting\b/i.test(msg)) return {};

  let targetDate: Date | undefined;
  const dateMatch = lower.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (dateMatch) {
    const [y, m, d] = dateMatch[1].split("-").map(Number);
    targetDate = new Date(Date.UTC(y, m - 1, d, 0, 0, 0));
  } else if (/\btomorrow\b/.test(lower)) {
    const now = new Date();
    targetDate = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0));
  } else if (/\btoday\b/.test(lower)) {
    const now = new Date();
    targetDate = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0));
  }

  let hours: number | undefined, mins: number | undefined;
  const timeAmPm = lower.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/);
  const time24h = lower.match(/\b(\d{1,2}):(\d{2})\b/);
  if (timeAmPm) {
    hours = Number(timeAmPm[1]) % 12;
    mins = Number(timeAmPm[2] || 0);
    if (timeAmPm[3] === "pm") hours += 12;
  } else if (time24h) {
    hours = Number(time24h[1]);
    mins = Number(time24h[2]);
  }

  let durationMin = 60;
  const durMin = lower.match(/\bfor\s+(\d{1,3})\s*(min|mins|minutes)\b/);
  const durHour = lower.match(/\bfor\s+(\d{1,2})\s*(hr|hour|hours)\b/);
  if (durMin) durationMin = Number(durMin[1]);
  else if (durHour) durationMin = Number(durHour[1]) * 60;

  const titleMatch = msg.match(/meeting(?: with ([\w\s.\-]+))?/i);
  const title = titleMatch?.[1] ? `Meeting with ${titleMatch[1].trim()}` : "Meeting";

  if (!targetDate || hours === undefined || mins === undefined) {
    return { title, durationMin }; // missing bits – we'll ask follow-up in the handler
  }

  const yyyy = targetDate.getUTCFullYear();
  const mm = String(targetDate.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(targetDate.getUTCDate()).padStart(2, "0");
  const hh = String(hours).padStart(2, "0");
  const mi = String(mins).padStart(2, "0");
  const when = `${yyyy}-${mm}-${dd} ${hh}:${mi}`;
  return { when, durationMin, title };
}


function parseNotesFrom(text: string): { action: "list" | "save" | "unknown"; title?: string; body?: string } {
  const msg = text.trim();
  if (!/\bnotes?\b/i.test(msg)) return { action: "unknown" };
  const lower = msg.toLowerCase();

  if (/\b(list|show|view|see)\b/.test(lower) || /\bmy notes\b/.test(lower)) {
    return { action: "list" };
  }

  if (/\b(save|add|make|create|new)\b/.test(lower) || /note:/.test(lower)) {
    let body = "";
    const afterColon = msg.match(/note[s]?\s*:\s*(.+)$/i);
    if (afterColon) body = afterColon[1].trim();
    if (!body) {
      const afterWord = msg.split(/notes?\b/i)[1]?.trim() || "";
      body = afterWord.replace(/^(to|about|that|this)\s+/i, "").trim();
    }
    const title = body.length > 40 ? body.slice(0, 37) + "..." : (body || "Untitled");
    return { action: "save", title, body: body || "…" };
  }

  const afterWord = msg.split(/notes?\b/i)[1]?.trim() || "";
  if (afterWord) {
    const title = afterWord.length > 40 ? afterWord.slice(0, 37) + "..." : afterWord;
    return { action: "save", title, body: afterWord };
  }
  return { action: "list" };
}

const app = new Hono<{ Bindings: Env }>();

app.post("/api/chat", async c => {
  const body = await c.req
    .json<{ message?: string; sessionId?: string }>()
    .catch(() => ({ message: "", sessionId: "default" }));
  const sessionId = body.sessionId || "default";
  const msg = String(body.message || "").trim();
  const msgLower = msg.toLowerCase();

  if (/\bmeeting\b/i.test(msg)) {
    const parsed = parseMeetingFrom(msg);
    if (!parsed.when && (!/(\d{4}-\d{2}-\d{2})/.test(msgLower)) && !/\b(tomorrow|today)\b/.test(msgLower)) {
      return c.json({ text: 'When is the meeting? (e.g., "tomorrow 3pm")' });
    }
    if (!parsed.when) {
      return c.json({ text: 'What time? (e.g., "3pm" or "15:00")' });
    }
    const title = parsed.title || "Meeting";
    const durationMin = parsed.durationMin ?? 60;
    return await createEventReal(c, sessionId, title, parsed.when, durationMin);
  }

  if (/\bnotes?\b/i.test(msg)) {
    const n = parseNotesFrom(msg);
    if (n.action === "list") {
      const rows = await c.env.DB
        .prepare("SELECT id, title, body, created_at FROM notes WHERE session_id = ? ORDER BY id DESC LIMIT 10")
        .bind(sessionId)
        .all<{ id: number; title: string; body: string; created_at: number }>();
      return c.json({
        text: rows.results.length ? `Here are your latest ${rows.results.length} notes.` : "You have no notes yet.",
        tools: [{
          name: "notes",
          result: {
            notes: rows.results.map(r => ({
              id: r.id,
              title: r.title,
              body: r.body,
              created_at: new Date(r.created_at * 1000).toISOString()
            }))
          }
        }]
      });
    }
    if (n.action === "save") {
      if (!n.body) return c.json({ text: 'What should I note down? (e.g., "note: buy milk")' });
      const title = n.title || "Untitled";
      await c.env.DB
        .prepare("INSERT INTO notes (session_id, title, body, created_at) VALUES (?, ?, ?, ?)")
        .bind(sessionId, title, n.body, Math.floor(Date.now() / 1000))
        .run();
      return c.json({
        text: `Saved note: "${title}"`,
        tools: [{ name: "notes", result: { saved: true, title } }]
      });
    }
    const rows = await c.env.DB
      .prepare("SELECT id, title, body, created_at FROM notes WHERE session_id = ? ORDER BY id DESC LIMIT 10")
      .bind(sessionId)
      .all<{ id: number; title: string; body: string; created_at: number }>();
    return c.json({
      text: rows.results.length ? `Here are your latest ${rows.results.length} notes.` : "You have no notes yet.",
      tools: [{
        name: "notes",
        result: {
          notes: rows.results.map(r => ({
            id: r.id,
            title: r.title,
            body: r.body,
            created_at: new Date(r.created_at * 1000).toISOString()
          }))
        }
      }]
    });
  }

  if (msgLower.includes("connect google")) {
    const { url, state, codeVerifier } = await buildGoogleAuthUrl(c.req, c.env);
    await c.env.DB.prepare(
      "INSERT INTO oauth_sessions (state, code_verifier, provider) VALUES (?, ?, ?)"
    ).bind(state, codeVerifier, "google").run();

    return c.json({
      text: "Click to connect Google Calendar.",
      tools: [{ name: "google_calendar", result: { url } }]
    });
  }

  if (msgLower.startsWith("diag scopes")) {
    const token = await getTokenFromDb(c.env.DB, sessionId, "google", c.env);
    if (!token) return c.json({ text: 'Not connected to Google. Say "Connect Google" first.' });

    const r = await fetch("https://oauth2.googleapis.com/tokeninfo?access_token=" + encodeURIComponent(token.accessToken));
    const j = await r.json();
    return c.json({ text: `tokeninfo ${r.status}`, tools: [{ name: "google_calendar", result: j }] });
  }

  if (msgLower.startsWith("diag calendar")) {
    const token = await getTokenFromDb(c.env.DB, sessionId, "google", c.env);
    if (!token) return c.json({ text: 'Not connected to Google. Say "Connect Google" first.' });

    const r1 = await fetch("https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=5", {
      headers: { Authorization: `Bearer ${token.accessToken}` }
    });
    const j1 = await r1.json();

    const r2 = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
      headers: { Authorization: `Bearer ${token.accessToken}` }
    });
    const j2 = await r2.json();

    return c.json({
      text: `Diag: calendarList ${r1.status}, userinfo ${r2.status}`,
      tools: [{ name: "google_calendar", result: { calendarList: j1, userinfo: j2 } }]
    });
  }

  if (msgLower.startsWith("list events")) {
    const token = await getTokenFromDb(c.env.DB, sessionId, "google", c.env);
    if (!token) return c.json({ text: 'Not connected to Google. Say "Connect Google" first.' });

    const now = new Date();
    const nextWeek = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    const params = new URLSearchParams({
      timeMin: now.toISOString(),
      timeMax: nextWeek.toISOString(),
      singleEvents: "true",
      orderBy: "startTime",
      maxResults: "5"
    });

    const r = await fetch(`https://www.googleapis.com/calendar/v3/calendars/primary/events?${params}`, {
      headers: { Authorization: `Bearer ${token.accessToken}` }
    });
    const json = await r.json();
    if (!r.ok) {
      return c.json({ text: `Google API error: ${r.status}`, tools: [{ name: "google_calendar", result: json }] });
    }
    return c.json({
      text: `Found ${json.items?.length ?? 0} events in the next 7 days.`,
      tools: [{ name: "google_calendar", result: { events: json.items ?? [] } }]
    });
  }

  if (msgLower.startsWith("create event")) {
    const parts = msg.split("|").map(s => s.trim());
    if (parts.length < 3) {
      return c.json({ text: 'Usage: create event | Title | 2025-10-27 18:00 | 60' });
    }
    const title = parts[1];
    const when = parts[2];
    const durationMin = Number(parts[3] || 60);
    return await createEventReal(c, sessionId, title, when, durationMin);
  }

  if (msgLower.startsWith("save note")) {
    const parts = msg.split("|").map(s => s.trim());
    if (parts.length < 3) return c.json({ text: 'Usage: save note | Title | content' });
    const title = parts[1];
    const content = parts.slice(2).join(" | ");
    await c.env.DB
      .prepare("INSERT INTO notes (session_id, title, body, created_at) VALUES (?, ?, ?, ?)")
      .bind(sessionId, title, content, Math.floor(Date.now() / 1000))
      .run();
    return c.json({ text: `Saved note: "${title}"`, tools: [{ name: "notes", result: { saved: true, title } }] });
  }

  if (msgLower.startsWith("list notes")) {
    const rows = await c.env.DB
      .prepare("SELECT id, title, body, created_at FROM notes WHERE session_id = ? ORDER BY id DESC LIMIT 10")
      .bind(sessionId)
      .all<{ id: number; title: string; body: string; created_at: number }>();
    return c.json({
      text: rows.results.length ? `Here are your latest ${rows.results.length} notes.` : "You have no notes yet.",
      tools: [{
        name: "notes",
        result: {
          notes: rows.results.map(r => ({
            id: r.id,
            title: r.title,
            body: r.body,
            created_at: new Date(r.created_at * 1000).toISOString()
          }))
        }
      }]
    });
  }

  const agentHandle = await getAgentByName<Env, PersonalAssistant>(
    c.env.PersonalAssistant,
    sessionId
  );
  const req = new Request("https://agent/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  const resp = await agentHandle.fetch(req);
  return new Response(resp.body, resp);
});

app.get("/oauth/callback", async c => {
  const u = new URL(c.req.url);
  const provider = u.searchParams.get("provider");
  if (provider !== "google") return c.text("Unsupported provider", 400);

  const result = await handleGoogleCallback(c.env, u);
  if (!result.ok) return c.text(result.error ?? "OAuth failed", 400);

  return c.text("Authentication complete. You can close this tab and return to the app.");
});

app.route("/", pages);

export default app as any;
