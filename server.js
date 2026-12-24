import http from 'node:http';
import { readFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

// Read KEY=value lines from .env and .env.local when the variable is not
// already set in the real environment. Project secrets always win.
function loadEnvFiles() {
  for (const name of ['.env', '.env.local']) {
    let text;
    try {
      text = readFileSync(path.join(__dirname, name), 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!m || process.env[m[1]] !== undefined) continue;
      let value = m[2];
      if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
      process.env[m[1]] = value;
    }
  }
}
loadEnvFiles();

const PORT = Number(process.env.PORT) || 3000;

// Any OpenAI-compatible chat provider works. The default is Baseten with
// OpenAI GPT-OSS-120B (BASETEN_API_KEY). Pick another with AI_PROVIDER, or set
// AI_API_URL and AI_MODEL yourself. AI_API_KEY works for every provider.
// The AI key stays on the server. It is never sent to the browser.
const PROVIDERS = {
  baseten: {
    url: 'https://inference.baseten.co/v1/chat/completions',
    model: 'openai/gpt-oss-120b',
    keyEnv: 'BASETEN_API_KEY',
  },
  groq: {
    url: 'https://api.groq.com/openai/v1/chat/completions',
    model: 'openai/gpt-oss-120b',
    keyEnv: 'GROQ_API_KEY',
  },
  gemini: {
    url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    model: 'gemini-3.8-flash',
    keyEnv: 'GEMINI_API_KEY',
  },
  openrouter: {
    url: 'https://openrouter.ai/api/v1/chat/completions',
    model: 'openrouter/free',
    keyEnv: 'OPENROUTER_API_KEY',
  },
};

const PROVIDER_ORDER = ['gemini', 'groq', 'openrouter', 'baseten'];

// Pick the provider: AI_PROVIDER wins. If it is not set, use the provider whose
// key is present. With no key at all, default to Baseten.
function resolveProviderName() {
  const explicit = (process.env.AI_PROVIDER || '').trim().toLowerCase();
  if (explicit && PROVIDERS[explicit]) return explicit;
  for (const name of PROVIDER_ORDER) {
    if (process.env[PROVIDERS[name].keyEnv]) return name;
  }
  return 'baseten';
}

const PROVIDER_NAME = resolveProviderName();
const PROVIDER = PROVIDERS[PROVIDER_NAME];
const API_URL = process.env.AI_API_URL || PROVIDER.url;
const MODEL = process.env.AI_MODEL || PROVIDER.model;

// Optional: Google Maps Platform (Places API New) for real places near the
// group. Without GOOGLE_MAPS_API_KEY the app keeps working with the AI model
// alone. The key stays on the server and is never sent to the browser.
const GOOGLE_KEY = (process.env.GOOGLE_MAPS_API_KEY || '').trim();
const PLACES_URL = process.env.GOOGLE_PLACES_URL || 'https://places.googleapis.com/v1/places:searchText';
const PLACES_FIELDS = [
  'places.id',
  'places.displayName',
  'places.formattedAddress',
  'places.rating',
  'places.userRatingCount',
  'places.priceLevel',
  'places.regularOpeningHours.openNow',
  'places.types',
  'places.businessStatus',
].join(',');
const PLACES_TTL = 15 * 60 * 1000;
const placesCache = new Map();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function clean(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, max);
}

function readJsonBody(req, limit = 16000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('too_large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(Object.assign(new Error('bad_json'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

// ---- Films in cinemas now ---------------------------------------------------
// For Movie night, the AI model does not know what is in cinemas this week. The
// server reads the live weekend box office chart (Box Office Mojo) and Wikipedia
// summaries, then gives that list to the model as ground truth.
const MOVIE_UA = 'Decido/1.0 (student group decider)';
const MOVIE_TTL = 6 * 60 * 60 * 1000;
let movieCache = { at: 0, weekend: '', films: [] };

function decodeHtml(text) {
  return String(text)
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}

// Box Office Mojo weekend keys look like 2026W51: the ISO week of that weekend.
function weekendKey(weeksBack = 0) {
  const now = new Date();
  const friday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  friday.setUTCDate(friday.getUTCDate() - ((friday.getUTCDay() + 2) % 7) - weeksBack * 7);
  const t = new Date(friday);
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((t - yearStart) / 86400000 + 1) / 7);
  return `${t.getUTCFullYear()}W${String(week).padStart(2, '0')}`;
}

// Read the ranked film titles from the Box Office Mojo weekend chart page.
function parseBomWeekend(html) {
  const rows = html.match(/<tr[^>]*>[\s\S]*?<\/tr>/g) || [];
  const films = [];
  const seen = new Set();
  for (const row of rows) {
    const m = row.match(/<a[^>]*href="\/release\/rl\d+\/[^"]*"[^>]*>([^<]+)<\/a>/);
    if (!m) continue;
    const title = decodeHtml(m[1]).replace(/\s+/g, ' ').trim();
    if (!title) continue;
    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    films.push(title);
    if (films.length >= 60) break;
  }
  return films;
}

async function wikiJson(url, ms = 5000) {
  const r = await fetch(url, {
    headers: { 'User-Agent': MOVIE_UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(ms),
  });
  if (!r.ok) return null;
  return r.json();
}

// The genre labels the app offers, with the words Wikipedia uses for them.
// Only the first sentence of an article is checked, where the genre is stated.
const GENRE_WORDS = [
  ['Action & adventure', /\b(action|adventure|superhero|superheroes|espionage|spy|martial arts|heist|western|swashbuckler|kaiju|disaster)\b/i],
  ['Comedy', /\b(comedy|comedic|slapstick|satire|satirical|spoof|parody|farce|tragicomedy|tragicomic|romcom)\b/i],
  ['Horror & thriller', /\b(horror|slasher|thriller|suspense|gothic|mystery|zombie|vampire|ghost|haunting|found footage|monster)\b/i],
  ['Romance & drama', /\b(romance|romantic|drama|dramatic|melodrama|coming-of-age|tragedy|tragicomedy|tragicomic)\b/i],
  ['Sci-fi & fantasy', /\b(science fiction|sci-fi|sci fi|space opera|fantasy|fairy tale|mythological|dystopian|post-apocalyptic|time travel|cyberpunk)\b/i],
  ['Animation & family', /\b(animated|animation|family|children's|kids|stop-motion)\b/i],
  ['True story & documentary', /\b(documentary|biographical|biopic|true story|non-fiction|concert film)\b/i],
];

function firstSentence(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  const m = t.match(/^.*?[.!?](?=\s|$)/);
  return m ? m[0].trim() : t;
}

// A Wikipedia page counts only when its first sentence says it is a film.
// This drops pages about other things with the same name (for example "Ink").
function isFilmExtract(extract) {
  return /\b(film|movie|documentary|feature)\b/i.test(firstSentence(extract));
}

function filmGenres(extract) {
  const first = firstSentence(extract);
  return GENRE_WORDS.filter(([, re]) => re.test(first)).map(([label]) => label);
}

// Keep the first sentences of an extract, up to 240 characters.
function shortenExtract(extract) {
  const text = extract.replace(/\s+/g, ' ').trim();
  const sentences = text.match(/[^.!?]+[.!?]+(\s|$)/g) || [text];
  let out = '';
  for (const s of sentences) {
    if ((out + s).length > 240) break;
    out += s;
  }
  return (out || text.slice(0, 240)).trim();
}

// Read Wikipedia intros for many titles at once. One API call takes up to 45
// titles, so the whole box office chart needs only two or three calls. The
// calls are spaced out because Wikipedia blocks fast bursts of requests.
async function wikiExtracts(titles) {
  const out = new Map();
  for (let i = 0; i < titles.length; i += 45) {
    const chunk = titles.slice(i, i + 45);
    const url = `https://en.wikipedia.org/w/api.php?action=query&format=json&redirects=1&prop=extracts|pageprops&exintro=1&explaintext=1&ppprop=disambiguation&titles=${encodeURIComponent(chunk.join('|'))}`;
    let j = await wikiJson(url).catch(() => null);
    if (!j) {
      await new Promise((r) => setTimeout(r, 1500));
      j = await wikiJson(url).catch(() => null);
    }
    if (j) {
      const pages = new Map();
      for (const p of Object.values(j.query?.pages || {})) {
        if (p.extract && p.missing === undefined && !('disambiguation' in (p.pageprops || {}))) {
          pages.set(p.title.toLowerCase(), p.extract);
        }
      }
      const fix = new Map();
      for (const x of j.query?.normalized || []) fix.set(x.from.toLowerCase(), x.to.toLowerCase());
      for (const x of j.query?.redirects || []) fix.set(x.from.toLowerCase(), x.to.toLowerCase());
      for (const q of chunk) {
        const key = q.toLowerCase();
        const a = fix.get(key) || key;
        const e = pages.get(fix.get(a) || a) || pages.get(key);
        if (e) out.set(key, e);
      }
    }
    if (i + 45 < titles.length) await new Promise((r) => setTimeout(r, 300));
  }
  return out;
}

// Film intros for the chart titles, keyed by lowercased chart title. Film pages
// often carry a year in the title (for example "Hexed (2026 film)"), so one
// more grouped call tries those forms for the titles that found nothing.
async function loadFilmExtracts(titles) {
  const out = await wikiExtracts(titles);
  const missing = titles.filter((t) => !isFilmExtract(out.get(t.toLowerCase()) || ''));
  if (!missing.length) return out;

  const year = new Date().getFullYear();
  const suffixes = [` (${year} film)`, ' (film)', ` (${year - 1} film)`];
  const variants = [];
  for (const t of missing) for (const s of suffixes) variants.push(t + s);
  const more = await wikiExtracts(variants);
  for (const t of missing) {
    for (const s of suffixes) {
      const e = more.get((t + s).toLowerCase());
      if (isFilmExtract(e || '')) {
        out.set(t.toLowerCase(), e);
        break;
      }
    }
  }
  return out;
}

// Cached list of films in cinemas now: [{ title, blurb, genres }, ...].
// The whole weekend chart is read, not only the top 10, so a film that fits
// the group's genres can still be found when it sits lower on the chart.
async function getNowPlaying() {
  const now = Date.now();
  if (movieCache.films.length && now - movieCache.at < MOVIE_TTL) return movieCache;

  // Current weekend chart first, then last weekend (the chart can be empty early Friday).
  const tries = await Promise.all(
    [0, 1].map(async (weeksBack) => {
      const key = weekendKey(weeksBack);
      try {
        const r = await fetch(`https://www.boxofficemojo.com/weekend/${key}/`, {
          headers: { 'User-Agent': MOVIE_UA, Accept: 'text/html' },
          signal: AbortSignal.timeout(7000),
        });
        if (!r.ok) return { key, films: [] };
        return { key, films: parseBomWeekend(await r.text()) };
      } catch {
        return { key, films: [] };
      }
    }),
  );
  const found = tries.find((t) => t.films.length >= 3);

  if (!found) {
    console.error('[movies] could not read the cinema list');
    if (movieCache.films.length) return movieCache;
    return { at: 0, weekend: '', films: [] };
  }

  const timed = await Promise.race([
    loadFilmExtracts(found.films).catch(() => null),
    new Promise((resolve) => setTimeout(() => resolve(null), 12000)),
  ]);
  const films = [];
  found.films.forEach((title, i) => {
    const extract = timed?.get(title.toLowerCase()) || '';
    if (isFilmExtract(extract)) {
      films.push({ title, blurb: shortenExtract(extract), genres: filmGenres(extract) });
    } else if (i < 10) {
      // Keep the top 10 films even without a description, as before.
      films.push({ title, blurb: '', genres: [] });
    }
  });

  movieCache = { at: now, weekend: found.key, films };
  return movieCache;
}

// ---- Real places from Google Maps -------------------------------------------
// With GOOGLE_MAPS_API_KEY set and a city from the group, the server asks the
// Google Places API (New) Text Search for real places. The group's answers
// become Google filters:
//   - When is Today or Tonight -> openNow (only places open right now)
//   - Budget -> priceLevels (food only; parks and trails have no price level)
//   - Every search -> minRating 4.0
//   - Category + mood -> the search words and the place type
// The model then picks from that list and writes the description itself.
const PRICE_LEVELS = {
  'Under $10': ['PRICE_LEVEL_FREE', 'PRICE_LEVEL_INEXPENSIVE'],
  '$10-$25': ['PRICE_LEVEL_INEXPENSIVE', 'PRICE_LEVEL_MODERATE'],
  '$25-$50': ['PRICE_LEVEL_MODERATE', 'PRICE_LEVEL_EXPENSIVE'],
  '$50+': ['PRICE_LEVEL_MODERATE', 'PRICE_LEVEL_EXPENSIVE', 'PRICE_LEVEL_VERY_EXPENSIVE'],
};
const PRICE_WORD = {
  PRICE_LEVEL_FREE: 'free',
  PRICE_LEVEL_INEXPENSIVE: 'cheap ($)',
  PRICE_LEVEL_MODERATE: 'mid-price ($$)',
  PRICE_LEVEL_EXPENSIVE: 'pricey ($$$)',
  PRICE_LEVEL_VERY_EXPENSIVE: 'very pricey ($$$$)',
};
const MOOD_QUERIES = {
  things: {
    'Chill & cozy': 'quiet cafe or cozy park',
    'Active & outside': 'park, trail, or outdoor sport',
    'Creative': 'art studio, museum, or craft workshop',
    'Funny & loud': 'arcade, bowling, or karaoke',
    'Something new': 'fun things to do',
    'Surprise us': 'fun things to do',
    '': 'things to do',
  },
  food: {
    'Chill & cozy': 'cozy cafe or restaurant',
    'Active & outside': 'casual restaurant',
    'Creative': 'restaurant',
    'Funny & loud': 'fun restaurant for groups',
    'Something new': 'restaurant',
    'Surprise us': 'restaurant',
    '': 'restaurants',
  },
};
const GENERIC_TYPES = new Set(['point_of_interest', 'establishment', 'food', 'store', 'premise', 'geocode', 'political']);
// Places that are only for adults are never offered to this age group.
const ADULT_TYPES = new Set(['bar', 'night club', 'casino', 'liquor store']);
const PLANNER_PRICE = new Set(['PRICE_LEVEL_FREE', 'PRICE_LEVEL_INEXPENSIVE', 'PRICE_LEVEL_MODERATE', 'PRICE_LEVEL_EXPENSIVE', 'PRICE_LEVEL_VERY_EXPENSIVE']);
// A cinema ticket costs about $15, so these budgets mean home ideas only.
const CHEAP_TICKET = /free|under \$?10/i;

// The answer to the first question that matches, or ''.
function answerOf(answers, re) {
  const hit = (answers || []).find((a) => re.test(a.question));
  return String(hit?.answer || '').trim();
}

// The budget answer with plain hyphens, so '$10–$25' matches the tables.
function budgetFromAnswers(answers) {
  return answerOf(answers, /budget|cost|price|money/i).replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim();
}

// 'food' | 'things' | 'movie' | '' from the category and the topic.
function placeKind(category, topic) {
  const text = `${category || ''} ${topic || ''}`;
  if (/movie|film|cinema/i.test(text)) return 'movie';
  if (/food|eat|dinner|lunch|breakfast|snack|drink|coffee|restaurant|pizza|burger|taco|cafe/i.test(text)) return 'food';
  if (/things? to do|something to do|activit|hang ?out|fun/i.test(text)) return 'things';
  return '';
}

// Movie night: where the group wants to watch, the genres, and if the cinema
// is possible (not "At home", and the budget covers a ticket).
function movieMode(answers) {
  const where = answerOf(answers, /^where\b/i);
  return {
    where,
    genres: answerOf(answers, /genre/i),
    cinemaAllowed: where !== 'At home' && !CHEAP_TICKET.test(budgetFromAnswers(answers)),
  };
}

// The films to show the model for cinema ideas. Without a genre pick this is
// the top 10 of the chart, as before. With genres, films from the whole chart
// that fit the genres come first (best fit first, marked with `match`), then
// the rest of the top 10 as a fallback. Up to 12 films in total.
function cinemaFilmsFor(films, genresText) {
  const wants = (genresText || '').split(',').map((g) => g.trim()).filter((g) => GENRE_WORDS.some(([label]) => label === g));
  if (!wants.length) return films.slice(0, 10);

  const scored = films.map((f, order) => {
    const match = f.genres.filter((g) => wants.includes(g));
    return { film: { ...f, match }, hits: match.length, order };
  });
  const picks = scored
    .filter((x) => x.hits > 0)
    .sort((a, b) => b.hits - a.hits || a.order - b.order)
    .slice(0, 12)
    .map((x) => x.film);
  for (const x of scored) {
    if (picks.length >= 12) break;
    if (x.hits > 0 || x.order >= 10) continue;
    picks.push(x.film);
  }
  return picks;
}

// Turn the answers into one Google Text Search request. Returns null when the
// answers rule a place search out (no city, no matching category, or a budget
// that means home ideas instead of a paid place).
function buildPlacesPlan({ category, topic, location, answers }) {
  const kind = placeKind(category, topic);
  if (!kind || !location) return null;

  const budget = budgetFromAnswers(answers);
  const mood = answerOf(answers, /mood|vibe/i);
  const openNow = /^(today|tonight)$/i.test(answerOf(answers, /^when\b/i));

  if (kind === 'movie') {
    if (!movieMode(answers).cinemaAllowed) return null;
    return { textQuery: `movie theater in ${location}`, includedType: 'movie_theater', openNow, minRating: null, priceLevels: [] };
  }

  if (kind === 'food') {
    if (/free/i.test(budget)) return null; // no free restaurants: the model gives home ideas
    const cheap = /under \$?10/i.test(budget);
    const cuisine = answerOf(answers, /cuisine/i);
    const wantsCuisine = cuisine && !/^(anything|any|surprise us|no preference)$/i.test(cuisine);
    // A picked cuisine leads the search ("pizza restaurant in ..."). With
    // "Anything", fall back to the mood words.
    const words = wantsCuisine ? `${cuisine.replace(/\s*&\s*/g, ' ')} restaurant` : MOOD_QUERIES.food[mood] || MOOD_QUERIES.food[''];
    return {
      textQuery: `${cheap ? 'cheap ' : ''}${words} in ${location}`,
      includedType: 'restaurant',
      openNow,
      minRating: 4.0,
      priceLevels: PRICE_LEVELS[budget] || [],
    };
  }

  const free = /free/i.test(budget);
  const words = MOOD_QUERIES.things[mood] || MOOD_QUERIES.things[''];
  return {
    textQuery: `${free ? 'free ' : ''}${words} in ${location}`,
    includedType: null,
    openNow,
    minRating: 4.0,
    priceLevels: [], // parks, trails, and malls have no price level
  };
}

function placeFromGoogle(p) {
  const name = clean(p?.displayName?.text, 80);
  if (!name) return null;
  return {
    name,
    types: (Array.isArray(p?.types) ? p.types : [])
      .filter((t) => !GENERIC_TYPES.has(t))
      .map((t) => String(t).replace(/_/g, ' '))
      .slice(0, 3),
    rating: typeof p?.rating === 'number' ? Math.round(p.rating * 10) / 10 : null,
    reviews: Number.isFinite(p?.userRatingCount) ? p.userRatingCount : null,
    price: PRICE_WORD[p?.priceLevel] || '',
    open: typeof p?.regularOpeningHours?.openNow === 'boolean' ? p.regularOpeningHours.openNow : null,
    status: typeof p?.businessStatus === 'string' ? p.businessStatus : '',
    address: clean(p?.formattedAddress, 120),
  };
}

async function searchGooglePlaces(plan) {
  const body = { textQuery: plan.textQuery, pageSize: 20, languageCode: 'en' };
  if (plan.includedType) body.includedType = plan.includedType;
  if (plan.openNow) body.openNow = true;
  if (plan.minRating) body.minRating = plan.minRating;
  if (plan.priceLevels?.length) body.priceLevels = plan.priceLevels;

  const cacheKey = JSON.stringify(body);
  const hit = placesCache.get(cacheKey);
  if (hit && Date.now() - hit.at < PLACES_TTL) return hit.places;

  const r = await fetch(PLACES_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': GOOGLE_KEY,
      'X-Goog-FieldMask': PLACES_FIELDS,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  const text = await r.text();
  if (!r.ok) {
    console.error('[places] Google Maps error', r.status, text.slice(0, 200).replace(/\s+/g, ' '));
    return null;
  }

  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  const places = (Array.isArray(data?.places) ? data.places : [])
    .map(placeFromGoogle)
    .filter((p) => p && (!p.status || p.status === 'OPERATIONAL') && !p.types.some((t) => ADULT_TYPES.has(t)));
  // Two branches with the same name would waste a slot in the idea list.
  const unique = [];
  const seenNames = new Set();
  for (const p of places) {
    const key = p.name.toLowerCase();
    if (seenNames.has(key)) continue;
    seenNames.add(key);
    unique.push(p);
    if (unique.length >= 20) break;
  }

  if (placesCache.size >= 40) placesCache.clear();
  placesCache.set(cacheKey, { at: Date.now(), places: unique });
  return unique;
}

// One line per place for the model: facts only, so the model can write its own
// description without inventing details.
function placeLine(p) {
  const bits = [];
  if (p.types.length) bits.push(p.types.join(', '));
  if (p.rating) bits.push(`rating ${p.rating}${p.reviews ? ` (${p.reviews} reviews)` : ''}`);
  if (p.price) bits.push(`price ${p.price}`);
  if (p.open === true) bits.push('open now');
  else if (p.open === false) bits.push('closed now');
  if (p.address) bits.push(p.address);
  return `${p.name}${bits.length ? ` | ${bits.join(' | ')}` : ''}`;
}

// Step 1 of the Google Maps path: the AI model reads the group's answers and
// plans ONE Google Text Search. Returns:
//   { usePlaces: false }  the AI says this decision is not about going somewhere
//   { textQuery, ... }    a validated search plan
//   null                  the AI failed or gave nothing usable; the caller falls
//                         back to the built-in rules in buildPlacesPlan()
const PLANNER_SYSTEM = [
  'You are the search planner inside Decido, a friendly group decision helper for people aged 13 to 21.',
  "Your job: turn a group's answers into ONE Google Maps Text Search for real places to go to. Another step calls Google Maps. A later AI step writes the idea cards from the results.",
  'Reply with JSON only. No text before or after the JSON. No markdown or code fences.',
  'Use this exact shape: {"usePlaces":true,"searchWords":"...","openNow":false,"priceLevels":[],"minRating":4}',
  'Rules:',
  '- searchWords: 2 to 5 simple words for the kind of place, like "cozy cafe", "cheap pizza", "bowling alley", "quiet park", "art workshop". Use the topic, the mood, the budget, the cuisine (when a cuisine is picked, put it in searchWords, like "italian restaurant" or "thai food"), and the things to avoid. Do not write the city in searchWords.',
  '- openNow: true only when the group plans to go today or tonight.',
  '- priceLevels: for food places only. "Under $10" -> ["PRICE_LEVEL_INEXPENSIVE"]. "$10–$25" -> ["PRICE_LEVEL_INEXPENSIVE","PRICE_LEVEL_MODERATE"]. "$25–$50" -> ["PRICE_LEVEL_MODERATE","PRICE_LEVEL_EXPENSIVE"]. "$50+" -> ["PRICE_LEVEL_MODERATE","PRICE_LEVEL_EXPENSIVE","PRICE_LEVEL_VERY_EXPENSIVE"]. Not sure, or not food -> [].',
  '- minRating: 4 for most searches. 4.5 when the group wants something new or a surprise. Use steps of 0.5 only, or null.',
  '- usePlaces: false when a place search does not fit: the decision is not about going somewhere (a craft, a game at home, a film to watch, a school project), the budget is "Free only" for food, or the group wants to stay in. Then the other fields can be empty.',
  '- Safe and legal for ages 13 to 21: no bars, night clubs, lounges, casinos, or places only for adults.',
].join('\n');

function parseJsonObject(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '');
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const obj = JSON.parse(t.slice(start, end + 1));
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : null;
  } catch {
    return null;
  }
}

async function planPlacesWithAI({ topic, category, location, groupSize, answers }) {
  const key = process.env.AI_API_KEY || process.env[PROVIDER.keyEnv] || '';
  if (!key) return null;

  const answerLines = (answers || []).map((a) => `- ${a.question}: ${a.answer}`).join('\n');
  const user = [
    `The decision: ${topic}`,
    `Category: ${category}`,
    `Group size: ${groupSize}`,
    `City: ${location}`,
    'Answers from the group:',
    answerLines || '- (no extra answers)',
    'Plan ONE Google Maps Text Search as JSON only.',
  ].join('\n');

  const payload = {
    model: MODEL,
    messages: [
      { role: 'system', content: PLANNER_SYSTEM },
      { role: 'user', content: user },
    ],
    temperature: 0.4,
    max_tokens: 2500,
  };
  if (/gpt-oss/i.test(MODEL)) payload.reasoning_effort = 'low';

  const r = await fetch(API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) {
    console.error('[planner] model error', r.status, (await r.text()).slice(0, 200));
    return null;
  }

  let data;
  try {
    data = await r.json();
  } catch {
    return null;
  }
  let content = data?.choices?.[0]?.message?.content;
  if (Array.isArray(content)) content = content.map((p) => (typeof p === 'string' ? p : p?.text || '')).join('');
  const obj = parseJsonObject(content);
  if (!obj) return null;
  if (obj.usePlaces === false) return { usePlaces: false };

  const words = clean(typeof obj.searchWords === 'string' ? obj.searchWords : '', 80).replace(/[".\\]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!words) return null;

  const levels = (Array.isArray(obj.priceLevels) ? obj.priceLevels : []).filter((l) => PLANNER_PRICE.has(l));
  const mr = Number(obj.minRating);
  const minRating = Number.isFinite(mr) && mr > 0 ? Math.min(5, Math.ceil(mr * 2) / 2) : null;

  return {
    textQuery: `${words} in ${location}`,
    includedType: null,
    openNow: obj.openNow === true,
    minRating,
    priceLevels: levels,
  };
}

// Find real places with Google Maps. The rule table plans Food, Things to do,
// and Movie night. The AI planner runs only where the rules cannot plan: custom
// topics, or rounds with things to avoid. Returns null when no search is needed
// or Google fails; the AI then answers alone, as before.
async function lookupPlaces({ category, topic, location, groupSize, answers, previousTitles }) {
  const isMovie = /movie|film|cinema/i.test(`${category} ${topic}`);
  const freeFood = /free/i.test(budgetFromAnswers(answers)) && placeKind(category, topic) === 'food';
  const rulesPlan = buildPlacesPlan({ category, topic, location, answers });
  const hasAvoid = answers.some((a) => /avoid|no-go/i.test(a.question));

  let aiPlan = null;
  if (!isMovie && !freeFood && (!rulesPlan || hasAvoid)) {
    aiPlan = await planPlacesWithAI({ topic, category, location, groupSize, answers }).catch((err) => {
      console.error('[planner] AI plan failed:', err?.message);
      return null;
    });
    if (aiPlan && aiPlan.usePlaces === false) {
      console.log('[planner] the AI says this round needs no place search');
      return null;
    }
  }

  const plan = aiPlan || rulesPlan;
  if (!plan) return null;
  try {
    let places = await searchGooglePlaces(plan);
    if (places && places.length === 0 && plan.priceLevels.length) {
      // The price level filter can be too strict; try once without it.
      places = await searchGooglePlaces({ ...plan, priceLevels: [] });
    }
    if (places && places.length) {
      // "More ideas" must not show the same places again.
      const old = new Set(previousTitles.map((t) => t.toLowerCase()));
      const fresh = places.filter((p) => !old.has(p.name.toLowerCase()));
      if (fresh.length >= 3) places = fresh;
    }
    const count = places ? places.length : 0;
    console.log(`[places] ${aiPlan ? 'AI plan' : 'rules'}: ${plan.textQuery} -> ${count} places${count ? `: ${places.map((p) => p.name).join('; ')}` : ''}`);
    return places;
  } catch (err) {
    console.error('[places] Google Maps failed:', err?.message);
    return null;
  }
}

function buildPrompt({ topic, category, groupSize, groupBucket, location, answers, previousTitles, count, nowPlaying, places }) {
  const bucketHint = {
    solo: 'One person. Ideas must work alone, without a team.',
    small: 'A small group of 2 to 6 people. Everyone can take part.',
    medium: 'A group of 7 to 10 people. Keep it easy to organize and cheap per person. Use teams if it helps.',
    large: 'A group of 11 to 20 people. Prefer low-cost, low-logistics ideas that are easy for everyone to join. Use teams or rounds.',
    xlarge: 'A group of more than 20 people. Prefer big, flexible, low-cost ideas that scale. Use teams, stations, or rounds.',
    unknown: 'The exact group size is unknown. Prefer ideas that work for a few people or for many.',
  }[groupBucket];

  const isMovie = /movie|film/i.test(category || '') || /movie|film/i.test(topic || '');
  const budget = budgetFromAnswers(answers);
  const mood = answerOf(answers, /mood|vibe/i);
  const realPlaces = !isMovie && location && Array.isArray(places) && places.length ? places : null;
  const cinemas = isMovie && location && Array.isArray(places) && places.length ? places : null;

  const locationRules = !location
    ? [
        '- NO LOCATION WAS GIVEN. Do not name any real or made-up business, store, restaurant, cinema, park, street, venue, or city.',
        '- Give specific activities only. Use general settings like "a nearby park", "your kitchen", or "the living room".',
      ]
    : realPlaces
      ? [
          `Location: the group is in ${location}.`,
          '- REAL PLACES: a live list of real places found on Google Maps with the group\'s answers is given below. Choose every place-based idea from that list. Use each place once. Never invent a place, business, or address, and never name a place that is not on the list.',
          '- Use the place name, exactly as written in the list, as the title. Do not add extra words to the title.',
          '- Say what the group can do there and why it fits their answers in the pitch.',
          '- Write the pitch in your own simple words, using only the facts in the list: name, type, rating, price, open status, and address. Do not guess the menu, the prices, or what the place looks like inside.',
          '- The first step must say to check the place\'s hours and prices online before going.',
          '- Do not add a street address yourself. The place name is enough.',
          '- If the list has fewer places than ideas, give the remaining ideas without a specific place. Never repeat a place.',
          ...(budget === 'Free only'
            ? ['- The budget is Free only. Only pick a place that costs nothing to visit, like a park, trail, or public spot. If no place on the list is free, give a free idea that does not use a place.']
            : []),
        ]
      : isMovie
        ? [
            `Location: the group is in ${location}.`,
            cinemas
              ? '- A list of real cinemas near the group from Google Maps is given below. Never name a cinema that is not on that list.'
              : '- Do not name a cinema yourself.',
          ]
        : [
            `Location: the group is in ${location}.`,
            `- Build every idea around ${location}. Name real, well-known places in or near ${location}: parks, malls, libraries, community centres, board game cafes, cinemas, restaurants, rinks, trails, and similar spots.`,
            '- Put the place name in the title or the pitch. Say exactly what to do there and why it fits the group.',
            '- Only name a place when you are confident it exists. Never make up a business name or an address. If you are not sure, describe the kind of place instead (for example, "a local public library").',
            '- Do not add a street name or address unless you are sure it is right. The place name on its own is enough.',
            '- For food ideas, name real, budget-friendly spots in or near the location and say what to order.',
            '- If you are not sure a small shop or restaurant exists, use a well-known chain or describe the kind of place instead of guessing a name.',
            '- When an idea names a place, the first step must include checking its hours, prices, or address online.',
          ];

  // Movie night: cinema ideas use the live list of films in cinemas now; at-home
  // ideas use real, well-known films the model knows. "Where to watch" and the
  // budget decide how many of each. Without the live list, all ideas are at home.
  const movie = isMovie ? movieMode(answers) : null;
  const movieFilms = isMovie && Array.isArray(nowPlaying?.films) && nowPlaying.films.length ? nowPlaying.films : null;
  const wantCinema = Boolean(movie && movie.cinemaAllowed && movieFilms);
  const wantHome = Boolean(movie) && !(movie.where === 'At the cinema' && wantCinema);
  const cinemaIdeas = wantCinema ? (wantHome ? Math.ceil(count / 2) : count) : 0;
  const homeIdeas = count - cinemaIdeas;
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const cinemaFilms = movieFilms && cinemaIdeas > 0 ? cinemaFilmsFor(movieFilms, movie.genres) : [];
  const hasGenreMatch = cinemaFilms.some((f) => f.match?.length);

  const movieRules = !isMovie
    ? []
    : [
        `- MOVIE NIGHT: give ${plural(cinemaIdeas, 'cinema idea')} and ${plural(homeIdeas, 'at-home idea')}.`,
        '- Each idea is about ONE real film. Use the film name, exactly as written, as the title. Never invent a film title.',
        '- Write the pitch in your own simple, fun words: what kind of film it is and why it fits the mood, the time, and the genres. No spoilers, and do not list cast, directors, or studios.',
        ...(movie.genres
          ? [
              `- Genres the group picked: ${movie.genres}.${hasGenreMatch ? ' In the FILMS IN CINEMAS NOW list, films marked MATCH fit these genres.' : ''} Pick films that fit. If no film fits, pick the closest and say in the pitch that it is a close match.`,
              ...(hasGenreMatch ? ['- For cinema ideas, pick the films marked MATCH first. Use other films from the list only when there are not enough MATCH films.'] : []),
            ]
          : []),
        ...(cinemaIdeas > 0
          ? [
              '- CINEMA IDEAS: pick films from the FILMS IN CINEMAS NOW list below only, a different film for each idea. Use only the short description in that list; do not guess the plot.',
              cinemas
                ? '- For a cinema idea, the first step must name one cinema from the CINEMAS list below and say to check showtimes there. Never name a cinema that is not on the list.'
                : '- For a cinema idea, the first step must say to check showtimes at a local cinema. Do not name a cinema.',
            ]
          : []),
        ...(homeIdeas > 0
          ? [
              '- AT-HOME IDEAS: pick a real, well-known film that fits the genres and mood. Do not use a film from the FILMS IN CINEMAS NOW list. The first step must say to search for the film on streaming services or at the library and check where it is free or cheap to watch.',
              '- Pick films most people aged 13 to 21 can watch. If a film is rated R or 18+, say in the pitch to check with a parent first.',
              ...(/something new/i.test(mood) ? ['- The mood is "Something new", so choose recent at-home films from the last few years.'] : []),
            ]
          : []),
        ...(cinemaIdeas === 0 && CHEAP_TICKET.test(budget) ? ['- A cinema ticket costs about $15, so this budget means at-home ideas only.'] : []),
        '- If every film on the cinema list is already in NEVER REPEAT, use an at-home film idea instead. Do not repeat a film.',
      ];

  // Food: the cuisine answer decides what every idea should be. "Anything"
  // means a mix of different cuisines.
  const isFood = !isMovie && placeKind(category, topic) === 'food';
  const cuisine = answerOf(answers, /cuisine/i);
  const cuisinePick = cuisine && !/^(anything|any|surprise us|no preference)$/i.test(cuisine) ? cuisine : '';
  const foodRules = !isFood
    ? []
    : cuisinePick
      ? [
          `- FOOD: the group picked this cuisine: ${cuisinePick}. Every idea must be food from this cuisine. A real-place idea must serve this cuisine. If no place on the REAL PLACES list fits it, give an idea that does not name a place but still fits the cuisine.`,
        ]
      : [
          '- FOOD: the group has no cuisine in mind ("Anything"), so mix different cuisines across the ideas. Do not use the same cuisine twice.',
        ];

  const system = [
    'You are the idea engine inside Decido, a friendly group decision helper for people aged 13 to 21.',
    "You get a group's answers and invent fresh, specific ideas that fit them. Do not ask questions back.",
    'Reply with JSON only. No text before or after the JSON. No markdown or code fences.',
    'Use this exact shape: {"ideas":[{"emoji":"one emoji","title":"...","pitch":"...","why":["...","..."],"firstStep":"..."}]}',
    `Return exactly ${count} ideas. Each idea must use a different angle.`,
    'Rules for every idea:',
    '- Safe and legal for ages 13 to 21. No alcohol, smoking, vaping, drugs, weapons, dangerous dares, or meeting strangers alone.',
    '- Respect the budget. "Free only" means zero cost. Never suggest an idea that costs more than the budget.',
    '- Fit the time, the when, the mood, and the group size. For big groups, keep it cheap and easy to organize.',
    '- Make ideas concrete and specific, not generic. "Host a 3-round paper-plane contest in the park" is better than "Do something fun".',
    ...locationRules,
    ...movieRules,
    ...foodRules,
    '- "why" has exactly two short reasons that connect to the answers, like "Fits your free budget" or "Works for a big group".',
    '- "firstStep" is one small action the group can do right now to start, with no planning needed.',
    '- Avoid every title in the NEVER REPEAT list and anything too close to them.',
    '- Use simple, friendly English. No markdown, no numbering, no emojis in text fields.',
    '- Length limits: title at most 6 words (for a film idea, the title is just the film name; for a real-place idea, the title is just the place name), pitch at most 22 words, each why at most 14 words, firstStep at most 16 words.',
  ].join('\n');

  const answerLines = answers.map((a) => `- ${a.question}: ${a.answer}`).join('\n');
  const repeat = previousTitles.length ? previousTitles.map((t) => `- ${t}`).join('\n') : '- (none yet)';
  const filmLines = cinemaFilms.length
    ? [
        hasGenreMatch
          ? "FILMS IN CINEMAS NOW (live box office chart for this weekend, sorted for the group's genres). Films marked MATCH fit the genres they picked. Pick the cinema ideas from this list only, MATCH films first:"
          : 'FILMS IN CINEMAS NOW (live box office chart for this weekend). Pick the cinema ideas from this list only:',
        ...cinemaFilms.map((f) => `- ${f.title}${f.match?.length ? ` [MATCH: ${f.match.join(', ')}]` : ''}${f.blurb ? `: ${f.blurb}` : ''}`),
      ]
    : [];
  const placeLines = realPlaces
    ? [
        `REAL PLACES FROM GOOGLE MAPS (live list near ${location}, already filtered by the group's answers). Pick place-based ideas from this list only:`,
        ...realPlaces.map((p) => `- ${placeLine(p)}`),
      ]
    : cinemas && cinemaIdeas > 0
      ? [
          `CINEMAS NEAR ${location.toUpperCase()} FROM GOOGLE MAPS. Name one of these in the first step of each cinema idea:`,
          ...cinemas.map((p) => `- ${placeLine(p)}`),
        ]
      : [];
  const user = [
    `The decision: ${topic}`,
    `Category: ${category}`,
    `Group size: ${groupSize}. ${bucketHint}`,
    location ? `Location: ${location}` : 'Location: not given. Do not name any specific places, stores, venues, or cities.',
    'Answers from the group:',
    answerLines || '- (no extra answers)',
    ...filmLines,
    ...placeLines,
    'NEVER REPEAT these titles:',
    repeat,
    `Now give exactly ${count} new ideas as JSON only.`,
  ].join('\n');

  return { system, user };
}

// Pull complete {...} objects out of text, one by one. This is a safety net for
// answers like {idea1}},{idea2}: the model added an extra brace, so the whole
// text is not valid JSON, but each idea object on its own still is.
function parseIdeaObjects(text) {
  const found = [];
  const re = /\{\s*"(?:emoji|title)"/g;
  let m;
  while ((m = re.exec(text))) {
    const start = m.index;
    let depth = 0;
    let inStr = false;
    let esc = false;
    let end = -1;
    for (let i = start; i < text.length; i += 1) {
      const ch = text[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
      } else if (ch === '"') {
        inStr = true;
      } else if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end === -1) continue;
    try {
      const obj = JSON.parse(text.slice(start, end + 1));
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) found.push(obj);
      re.lastIndex = end + 1;
    } catch {
      // Not valid on its own either; keep scanning after this start.
    }
  }
  return found;
}

function parseIdeas(content, count) {
  if (typeof content !== 'string' || !content.trim()) return [];
  const text = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '');
  const out = [];
  const seen = new Set();

  const add = (list) => {
    for (const raw of list) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const title = clean(raw.title, 70);
      const pitch = clean(raw.pitch, 180);
      const firstStep = clean(raw.firstStep ?? raw.first_step, 180);
      if (!title || !pitch || !firstStep) continue;

      const key = title.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);

      let emoji = typeof raw.emoji === 'string' ? [...raw.emoji.trim()].slice(0, 2).join('') : '';
      if (!emoji) emoji = '✨';

      const why = (Array.isArray(raw.why) ? raw.why : typeof raw.why === 'string' ? [raw.why] : [])
        .map((w) => clean(w, 110))
        .filter(Boolean)
        .slice(0, 2);
      while (why.length < 2) why.push('Fits your answers.');

      out.push({ emoji, title, pitch, why, firstStep });
      if (out.length >= count) break;
    }
  };

  // Fast path: the whole answer is valid JSON.
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      const obj = JSON.parse(text.slice(start, end + 1));
      if (Array.isArray(obj?.ideas)) add(obj.ideas);
    } catch {
      // Fall through to the object-by-object pass.
    }
  }

  // Safety net: pick out each idea object that parses on its own.
  if (out.length < count) add(parseIdeaObjects(text));
  return out.slice(0, count);
}

async function handleIdeas(req, res) {
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.status || 400, { error: 'bad_request', message: 'Bad request.' });
  }

  const topic = clean(body.topic, 200) || 'Our group decision';
  const category = clean(body.category, 60) || 'General';
  const groupSize = clean(body.groupSize, 40) || 'Not sure yet';
  const groupBucket = ['solo', 'small', 'medium', 'large', 'xlarge', 'unknown'].includes(body.groupBucket)
    ? body.groupBucket
    : 'unknown';
  const location = clean(body.location, 80);
  const count = Math.min(Math.max(Number(body.count) || 4, 3), 5);
  const previousTitles = Array.isArray(body.previousTitles)
    ? body.previousTitles.slice(0, 30).map((t) => clean(t, 80)).filter(Boolean)
    : [];
  const answers = Array.isArray(body.answers)
    ? body.answers
        .slice(0, 12)
        .map((a) => ({ question: clean(a?.question, 60), answer: clean(a?.answer, 200) }))
        .filter((a) => a.question && a.answer)
    : [];

  const key = process.env.AI_API_KEY || process.env[PROVIDER.keyEnv] || '';
  if (!key) {
    return sendJson(res, 503, {
      error: 'no_key',
      message: `Missing ${PROVIDER.keyEnv} (or AI_API_KEY) on the server.`,
    });
  }

  // Movie night needs the live film list only when cinema ideas are possible.
  // Real places come from Google Maps (see lookupPlaces). Both run in parallel.
  const isMovieTopic = /movie|film|cinema/i.test(`${category} ${topic}`);
  const [nowPlaying, places] = await Promise.all([
    isMovieTopic && movieMode(answers).cinemaAllowed ? getNowPlaying().catch(() => null) : null,
    GOOGLE_KEY && location
      ? lookupPlaces({ category, topic, location, groupSize, answers, previousTitles }).catch((err) => {
          console.error('[places] lookup failed:', err?.message);
          return null;
        })
      : null,
  ]);

  const { system, user } = buildPrompt({ topic, category, groupSize, groupBucket, location, answers, previousTitles, count, nowPlaying, places });

  // Reasoning models like GPT-OSS spend output tokens on private reasoning before
  // they write the answer. A low effort keeps that short, and the token budget
  // leaves room for the reasoning plus the JSON. If the answer still comes back
  // empty or cut off, try once more with more room.
  const reasoningModel = /gpt-oss/i.test(MODEL);
  const attempts = [3200, 4500];
  let ideas = [];
  let lastNote = '';

  for (const maxTokens of attempts) {
    const payload = {
      model: MODEL,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      temperature: 0.9,
      max_tokens: maxTokens,
    };
    if (reasoningModel) payload.reasoning_effort = 'low';

    let upstream;
    try {
      upstream = await fetch(API_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(50000),
      });
    } catch (err) {
      console.error('[ideas] network error:', err?.message);
      return sendJson(res, 502, { error: 'upstream', message: 'Could not reach the AI model.' });
    }

    const raw = await upstream.text();
    if (!upstream.ok) {
      console.error('[ideas] model error', upstream.status, raw.slice(0, 300));
      return sendJson(res, 502, { error: 'upstream', message: 'The AI model returned an error.' });
    }

    let content = '';
    let finish = '';
    let reasoningLen = 0;
    try {
      const data = JSON.parse(raw);
      const msg = data?.choices?.[0]?.message || {};
      finish = data?.choices?.[0]?.finish_reason || '';
      if (typeof msg.content === 'string') content = msg.content;
      else if (Array.isArray(msg.content)) {
        content = msg.content.map((p) => (typeof p === 'string' ? p : p?.text || '')).join('');
      }
      reasoningLen = String(msg.reasoning || msg.reasoning_content || '').length;
    } catch {
      content = '';
    }

    ideas = parseIdeas(content, count);
    if (ideas.length >= 2) break;
    lastNote = `finish=${finish} contentLen=${content.length} reasoningLen=${reasoningLen} maxTokens=${maxTokens} preview=${content.slice(0, 700).replace(/\s+/g, ' ')}`;
  }

  if (ideas.length < 2) {
    console.error('[ideas] unreadable answer after retry:', lastNote);
    return sendJson(res, 502, { error: 'upstream', message: 'The AI model gave an unexpected answer.' });
  }

  return sendJson(res, 200, { ideas });
}

async function serveStatic(res, pathname) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad request');
    return;
  }

  if (rel === '/') rel = '/index.html';
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  try {
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error('not a file');
    const data = await readFile(filePath);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
}

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');

  if (pathname === '/api/ideas') {
    // The app can also be shown from another address (for example GitHub
    // Pages), with the server still running on its own host.
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'bad_request', message: 'Use POST.' });
    return handleIdeas(req, res);
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method not allowed');
    return;
  }

  return serveStatic(res, pathname);
});

server.listen(PORT, '0.0.0.0', () => {
  const keySet = Boolean(process.env.AI_API_KEY || process.env[PROVIDER.keyEnv]);
  console.log(`Decido is running at http://localhost:${PORT}`);
  console.log(`AI provider: ${PROVIDER_NAME} | model: ${MODEL} | key: ${keySet ? 'set' : 'missing'}`);
  console.log(`Google Maps places: ${GOOGLE_KEY ? 'set' : 'not set (AI only)'}`);
});
