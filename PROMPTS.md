# PROMPTS

## System prompt (agent role)

You are Personal Assistant. You manage user calendars, notes, and RAG search. Confirm before destructive actions. Prefer minimal, correct actions.

## Developer prompts

Route for NLP processing of notes query(analyses my implementation and creates a copy for second case)

You are a senior TypeScript engineer. Generate a DROP-IN code block for `src/index.ts` that mirrors the existing "meeting" NLP route but handles NOTES.

## Context (read before coding)

- The codebase already has a "meeting" fast-path that triggers on the word “meeting” and a fallback Agent. Your new block must sit ABOVE the fallback. You need to analyse its current behaviour, inputs, outputs, libraries and functions used to replicate it's function.

## Behavior to implement

- Trigger whenever the incoming message contains the word `note` or `notes` (case-insensitive).
- Decide action:
  - If verbs like `list/show/view/see` or phrase `my notes` are present → **list** recent notes (last 10, desc).
  - Otherwise, if verbs like `save/add/make/create/new` OR there is a `note:` prefix OR there is content after the keyword → **save** a note.
- Parse for save:
  - Preferred pattern: text after `note:` is the body.
  - Else: text after the `note/notes` keyword is treated as the body (trim common stop-words like `to/about/that/this`).
  - Title = first 40 chars of the body (ellipsis if longer); default "Untitled" if no content.
- Insert row: `INSERT INTO notes(session_id, title, body, created_at) VALUES (?, ?, ?, ?)`, with `created_at` as UNIX seconds.
- List query: `SELECT id, title, body, created_at FROM notes WHERE session_id = ? ORDER BY id DESC LIMIT 10`.
- Output:
  - On save: `{ text: \`Saved note: "TITLE"\`, tools: [{ name: "notes", result: { saved: true, title: TITLE } }] }`
  - On list: `{ text: \`Here are your latest N notes.\` OR "You have no notes yet.", tools: [{ name: "notes", result: { notes: [...] } }] }`
- If the message includes `note/notes` but neither save nor list can be determined, default to **list**.

## Deliverable

- Provide a single TypeScript code block that I can paste **inside** my `/api/chat` handler, ABOVE the Agent fallback.
- It must compile as-is with the rest of the file (assume `c.env.DB` is the D1 binding and `sessionId`, `msg` are already defined).
- Keep it concise; no external imports; no comments beyond the minimal needed for clarity.

## Acceptance checks

- Triggers on note/notes.
- Correctly picks save vs list from verbs or `note:` prefix.
- Uses the exact column names (`session_id, title, body, created_at`).
- Returns outputs in the same `{ text, tools }` pattern as the rest of the app.
