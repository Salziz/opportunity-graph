# Turning on the AI chat (about 10 minutes, free)

The website works without this. With it, visitors can ask questions in their own
words and follow up ("why?", "and for Kwame?"). The model never sees the database
directly: it asks for graph tools, the page runs them on Relate in the browser,
and the results go back to the model. `worker/worker.js` is a tiny Cloudflare
Worker that keeps the Groq API key secret and only allows this site to use it.

## 1. Get a free Groq API key

1. Go to <https://console.groq.com> and sign in (Google or GitHub works).
2. Open **API Keys** → **Create API Key**, name it `opportunity-graph`, copy it.
   Keep it private: don't paste it into the website, GitHub or a chat.

## 2. Create the Worker on Cloudflare

1. Sign up or log in at <https://dash.cloudflare.com> (free plan).
2. **Workers & Pages** → **Create** → **Create Worker** (start from "Hello World").
   Name it `opportunity-graph-chat` and press **Deploy**.
3. Press **Edit code**. Delete everything in the editor, paste the whole of
   [`worker/worker.js`](../worker/worker.js), then press **Deploy**.
4. Go back to the worker → **Settings** → **Variables and Secrets** → **Add**:
   type **Secret**, name `GROQ_API_KEY`, value = the key from step 1. **Deploy**.
5. Copy the worker's address, e.g. `https://opportunity-graph-chat.<you>.workers.dev`.
   Opening it in a browser should show `{"ok":true,...}`.

## 3. Point the website at it

Put the address in [`web/config.js`](../web/config.js):

```js
export const CHAT_URL = "https://opportunity-graph-chat.<you>.workers.dev/";
```

Commit and push; GitHub Pages redeploys in about a minute.

## Notes

- The worker only answers requests from `https://salziz.github.io` and localhost.
  To use another site, add a variable `ALLOWED_ORIGINS` (comma-separated).
- It fixes the model (`openai/gpt-oss-120b`, falling back to `openai/gpt-oss-20b` when the
  bigger model's free daily quota runs out), the system prompt and the tool list,
  and limits each visitor to 40 questions per 10 minutes, so it can't be used as a
  general free chatbot. Groq's free tier has its own daily limits.
- Add `?ai=off` to the website address to hide the chat and use only the buttons.
- Tests: `node --test worker/worker.test.mjs`.
