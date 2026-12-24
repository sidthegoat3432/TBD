# Decido

A group decider for people aged 13–21. Answer a few quick questions and get fresh ideas from an AI model, then pick one together.

## Run it

1. Add a Baseten key as `BASETEN_API_KEY` (see below).
2. Start the server:

```bash
npm start
```

Open http://localhost:3000. No install step is needed: the server uses only built-in Node modules.

## Put it online (Render)

GitHub Pages cannot run Decido. Pages only shows files: it cannot run `server.js`, and it cannot keep your keys off the page. Use a host that runs Node. The repo has a `render.yaml` file that sets Render up for you.

1. Sign in at https://render.com with your GitHub account.
2. Open https://render.com/deploy?repo=https://github.com/sidthegoat3432/TBD and pick the `main` branch.
3. When Render asks, paste your keys for `BASETEN_API_KEY` and `GOOGLE_MAPS_API_KEY`. Never put keys in the repo.
4. Deploy. Render gives you a public https link to share.

The free plan sleeps after 15 minutes with no visitors. The first visit after a quiet time can take up to a minute.

### GitHub Pages

The workflow in `.github/workflows/pages.yml` publishes the `public/` screens to GitHub Pages on each push to `main`. Set **Settings → Pages → Source** to **GitHub Actions** once. The page asks the Render server (`https://decido-39vg.onrender.com`) for ideas, so keep the Render service running. Without Render, the screens still show but ideas will not load.

## AI provider: Baseten with OpenAI GPT-OSS-120B (default)

1. Go to https://app.baseten.co/settings/api_keys and create an API key.
2. Save the key as `BASETEN_API_KEY` in Freebuff under **Settings → Project settings → Secrets**, or put it in `.env`.
3. Start the server. It uses the model `openai/gpt-oss-120b`.

Baseten has no free plan. New accounts get one-time trial credits (the amount is not published). After that, GPT-OSS-120B costs $0.10 per million input tokens and $0.50 per million output tokens. One Decido round uses about 2,000 tokens, so about $0.0004 per round.

The key is picked by name: `BASETEN_API_KEY` selects Baseten, `GEMINI_API_KEY` selects Gemini, `GROQ_API_KEY` selects Groq and `OPENROUTER_API_KEY` selects OpenRouter. Set `AI_PROVIDER` only when you use the generic `AI_API_KEY`.

| `AI_PROVIDER` | Key variable | Notes | Default model |
|---|---|---|---|
| `baseten` (default) | `BASETEN_API_KEY` | Trial credits, then paid | `openai/gpt-oss-120b` |
| `gemini` | `GEMINI_API_KEY` | Free tier, age 18+ | `gemini-3.8-flash` |
| `groq` | `GROQ_API_KEY` | Free plan, no card | `openai/gpt-oss-120b` |
| `openrouter` | `OPENROUTER_API_KEY` | Free models, 50 requests a day | `openrouter/free` |

Free plans and model names change over time. Override the provider defaults with `AI_API_URL` and `AI_MODEL`.

The key stays on the server and never reaches the browser.

## Files

- `server.js` — small web server and the `POST /api/ideas` route that calls the AI model.
- `public/index.html` — page shell and fonts.
- `public/styles.css` — the Tangerine Pop design.
- `public/app.js` — the 5-screen flow: start, questions, thinking, ideas, pick and winner.

## Movie night: what to watch

**Movie night** adds two questions after the mood question:

- **Where do you want to watch?** At the cinema, At home, or Either.
- **What genres do you feel like?** Pick up to 2, or "Surprise us".

Every idea is one real film, and the film name is the idea title.

- **Cinema ideas** come from the live weekend box office chart (Box Office Mojo), with a short Wikipedia description and genre words for each film. The server reads the whole chart (about 40 to 50 films), not only the top 10. When the group picks genres, films that fit come first in the list the model sees and are marked MATCH, so the picks match the genres and are not just the biggest films. The model picks from that list only. If no film fits the genres, it picks the closest and says so in the pitch. The first step names a real cinema near the city from Google Maps (when a city was given), or says to check showtimes at a local cinema. The list is cached for 6 hours in server memory.
- **At-home ideas** are real, well-known films the model chooses to fit the genres and mood. The first step says to search for the film on streaming services or at the library and check where it is free or cheap to watch. If a film is rated R or 18+, the pitch says to check with a parent first.
- **Where to watch** sets the mix: all cinema, all at home, or half and half for "Either".
- **Budget:** a cinema ticket costs about $15. With "Free only" or "Under $10", all ideas are at home.
- If the box office list cannot be read, all ideas are at home. No cinema film is named then.

## Real places from Google Maps (optional)

When `GOOGLE_MAPS_API_KEY` is set and the group gives a city, each round runs in three steps:

1. **Plan the search.** Built-in rules turn the answers into one Google Maps search plan: search words, place type, open now, price levels, minimum rating. For a custom topic ("Something else") or when "Things to avoid" is filled in, the AI model writes the search words, open now, price levels, and minimum rating instead, and can say that no place search fits this round (for example a craft or a game at home).
2. **Google Maps filters.** The server calls the **Google Places API (New) Text Search** with that plan and gets up to 20 real places. Closed places, bars, night clubs, and casinos are dropped. Duplicate names are merged, and places already used in "More ideas" are skipped.
3. **AI writes the cards.** The model gets the place list as facts (name, type, rating, price level, open status, address) and writes the title, pitch, reasons, and first step in its own words. It must not invent places or details. If the list has fewer places than ideas, the other ideas have no place.

How the answers become the search plan:

| Answer | Google filter |
|---|---|
| Location | Part of the search text (`... in Mississauga, Ontario`) |
| When: Today or Tonight | `openNow: true` (only places open right now) |
| Budget (Food only) | `priceLevels`: Under $10 → cheap; $10–$25 → cheap or mid-price; $25–$50 and $50+ → mid-price and up |
| Budget: Free only | Food and Movie night skip Google and give free ideas at home; Things to do searches `free ...` and the model picks only free spots |
| Mood + category | The search words and the place type (for example, `arcade, bowling, or karaoke in Mississauga`, or `restaurant` for food) |
| Everything | `minRating: 4.0` (4.5 for something new), up to 20 places, closed places and bars/casinos dropped, duplicate names merged |

Movie night always searches for `movie_theater`, so the first step can name a real cinema near the city. The film titles still come from the live box office list above.

Most rounds with a city make one AI call for the cards. The AI planner is one extra small model call, and it runs only for custom topics, rounds with "Things to avoid", or when the rules have no plan.

Secrets from Freebuff win. For local runs, the server also reads `.env` and `.env.local` from the project folder.

**Get a key (no card):**

1. Sign in with a personal Google Account and open https://console.cloud.google.com/google/maps-hosted/tos to get a free **Maps Demo Key**. It gives 100 requests a day per API, and Places API (New) is included.
2. Save the key as `GOOGLE_MAPS_API_KEY` in Freebuff under **Settings → Project settings → Secrets**, or put it in `.env`.
3. Start the server. The startup log shows `Google Maps places: set`.

With a standard Google Cloud key, add billing and enable **Places API (New)**. The fields used here (name, address, rating, price level, open status) are billed as the Text Search Enterprise SKU: 1,000 free calls a month, then about $35 per 1,000 calls. One Decido round makes one search. Results are cached for 15 minutes in server memory.

Without the key, or if Google returns an error, the app still works: the model answers alone, as before. The key stays on the server.

## Location and device layout

- The location question is optional. With a city (for example, Mississauga), ideas use real places in or near that city: from Google Maps when `GOOGLE_MAPS_API_KEY` is set, otherwise from the model's own knowledge. Without a city, the prompt tells the model to avoid all specific places and give activities only.
- The start screen has a **Phone / Laptop / iPad** switch. The default comes from the screen width. The layout follows the choice and is saved in the browser.
