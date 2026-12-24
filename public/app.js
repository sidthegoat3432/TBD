// Decido - front-end flow. No frameworks, no build step.

const app = document.getElementById('app');

// Ideas come from the Decido server. The screens can also be opened from a
// static host like GitHub Pages. Then they ask the server on Render instead.
const SERVER_ORIGIN = 'https://decido-39vg.onrender.com';
const PAGE_HOST = window.location.hostname;
const SAME_SERVER =
  /^(localhost|127\.0\.0\.1)$/.test(PAGE_HOST) || PAGE_HOST.endsWith('.onrender.com') || PAGE_HOST.endsWith('.freebuff.site');
const API_BASE = SAME_SERVER ? '' : SERVER_ORIGIN;

const MAX_BATCHES = 3;

const ERROR_TEXT = {
  no_key: 'The idea maker is not switched on yet. Add your AI key as BASETEN_API_KEY in Settings → Project settings → Secrets. Then tap Try again.',
  upstream: 'The idea maker took too long or had a hiccup. Tap Try again.',
  bad_request: 'Something in the request was not right. Go back and try again.',
  network: 'We could not reach the server. Check your connection and tap Try again.',
};

const PEOPLE = [
  { label: '1', caption: 'Just me', chip: 'Just me', bucket: 'solo' },
  { label: '2', caption: '2 people', chip: '2 people', bucket: 'small' },
  { label: '3', caption: '3 people', chip: '3 people', bucket: 'small' },
  { label: '4', caption: '4 people', chip: '4 people', bucket: 'small' },
  { label: '5', caption: '5 people', chip: '5 people', bucket: 'small' },
  { label: '6', caption: '6 people', chip: '6 people', bucket: 'small' },
  { label: '7–10', caption: 'Small group', chip: '7–10 people', bucket: 'medium' },
  { label: '11–20', caption: 'Big group', chip: '11–20 people', bucket: 'large' },
  { label: '20+', caption: 'Huge group', chip: '20+ people', bucket: 'xlarge' },
  { label: 'Not sure yet', caption: 'We will see', chip: 'Group size open', bucket: 'unknown' },
];

const CATEGORIES = [
  { value: 'things', emoji: '🎉', label: 'Things to do', topic: 'What should we do together?' },
  { value: 'food', emoji: '🍕', label: 'Food', topic: 'What should we eat?' },
  { value: 'movie', emoji: '🎬', label: 'Movie night', topic: 'What should we watch?' },
  { value: 'project', emoji: '💡', label: 'Project idea', topic: 'What should we make or try?' },
  { value: 'other', emoji: '✍️', label: 'Something else', topic: null },
];

const QUESTIONS = [
  { id: 'people', type: 'people', title: 'How many people are deciding?', sub: 'Tap the number or range that fits best.' },
  { id: 'category', type: 'category', title: 'What are we deciding?', sub: 'Pick one. Choose “Something else” to type your own.' },
  { id: 'location', type: 'location', title: 'Where are you? (optional)', sub: 'Add a city to get ideas with real places nearby. Skip it and you still get ideas, just with no specific stores or places.' },
  { id: 'when', type: 'choice', title: 'When is it happening?', sub: 'Pick the closest one.', options: ['Today', 'Tonight', 'This weekend', 'This week', 'No set time'] },
  { id: 'time', type: 'choice', title: 'How much time do you have?', sub: 'Pick the closest one.', options: ['Under 1 hour', '1–2 hours', 'Half a day', 'All day', 'No limit'] },
  { id: 'budget', type: 'choice', title: 'What is the budget per person?', sub: 'Pick one. “Free only” means zero cost.', options: ['Free only', 'Under $10', '$10–$25', '$25–$50', '$50+', 'Not sure'] },
  { id: 'mood', type: 'choice', title: 'What is the mood?', sub: 'Pick the vibe that fits best.', options: ['Chill & cozy', 'Active & outside', 'Creative', 'Funny & loud', 'Something new', 'Surprise us'] },
  {
    id: 'foodCuisine',
    foodOnly: true,
    type: 'cuisine',
    title: 'What kind of food sounds good?',
    sub: 'Pick a cuisine. Choose “Anything” for all kinds, or “Other” to type your own.',
    options: ['Anything', 'Italian', 'Mexican', 'Chinese', 'Japanese & sushi', 'Indian', 'Thai', 'Korean', 'Vietnamese', 'Middle Eastern', 'Mediterranean & Greek', 'American & burgers', 'Pizza', 'Fried chicken', 'Caribbean', 'African', 'Other'],
  },
  { id: 'movieWhere', movieOnly: true, type: 'choice', title: 'Where do you want to watch?', sub: 'Pick one. “Either” gives a mix of cinema and at-home ideas.', options: ['At the cinema', 'At home', 'Either'] },
  {
    id: 'movieGenres',
    movieOnly: true,
    type: 'multi',
    max: 2,
    title: 'What genres do you feel like?',
    sub: 'Pick up to 2. Or tap “Surprise us”.',
    options: ['Action & adventure', 'Comedy', 'Horror & thriller', 'Romance & drama', 'Sci-fi & fantasy', 'Animation & family', 'True story & documentary', 'Surprise us'],
  },
  { id: 'avoid', type: 'text', title: 'Anything to avoid?', sub: 'Optional. Tell the idea maker what is a no-go.', placeholder: 'For example: no nuts, no loud places, no long walks' },
];

const THINK_LINES = ['Reading your answers…', 'Finding ideas that fit…', 'Checking time and budget…', 'Adding a little sparkle…'];

const state = {
  screen: 'start',
  qIndex: 0,
  locked: false,
  answers: freshAnswers(),
  ideas: [],
  freshIdeaIds: new Set(),
  loved: new Set(),
  batches: 0,
  loadingMore: false,
  moreError: '',
  error: null,
  votes: {},
  tieIds: [],
  winnerId: null,
  reqToken: 0,
  device: 'phone',
  deviceAuto: true,
};

let thinkTimer = null;

function freshAnswers() {
  return { people: null, category: null, customTopic: '', location: '', when: null, time: null, budget: null, mood: null, foodCuisine: '', movieWhere: '', movieGenres: [], avoid: '' };
}

/* ---------- Helpers ---------- */

function esc(value = '') {
  return String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function el(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html.trim();
  return tpl.content.firstElementChild;
}

function prefersReducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function voteText(n) {
  return `${n} vote${n === 1 ? '' : 's'}`;
}

/* ---------- State changes ---------- */

function resetRun() {
  state.qIndex = 0;
  state.locked = false;
  state.answers = freshAnswers();
  state.ideas = [];
  state.freshIdeaIds = new Set();
  state.loved = new Set();
  state.batches = 0;
  state.loadingMore = false;
  state.moreError = '';
  state.error = null;
  state.votes = {};
  state.tieIds = [];
  state.winnerId = null;
  state.reqToken += 1;
  stopThinkTicker();
}

function beginRun() {
  resetRun();
  state.screen = 'question';
  render();
}

function startOver() {
  resetRun();
  state.screen = 'start';
  render();
}

/* ---------- Render ---------- */

function render(opts = {}) {
  let node;
  switch (state.screen) {
    case 'question':
      node = viewQuestion();
      break;
    case 'thinking':
      node = viewThinking();
      break;
    case 'ideas':
      node = viewIdeas();
      break;
    case 'pick':
      node = viewPick();
      break;
    case 'winner':
      node = viewWinner();
      break;
    default:
      node = viewStart();
  }

  app.replaceChildren(node);

  if (!opts.keepScroll) {
    window.scrollTo(0, 0);
  } else {
    // Same screen, new content: do not replay the page enter animation.
    node.classList.add('no-enter');
  }

  const focusTarget = app.querySelector('[data-focus]');
  if (focusTarget) focusTarget.focus({ preventScroll: true });
}

/* ---------- Screen 1: Start ---------- */

function viewStart() {
  const node = el(`
    <section class="screen hero" aria-labelledby="heroTitle">
      <div class="hero-decor" aria-hidden="true">
        <div class="sunburst"></div>
        <span class="sticker st1">🍊</span>
        <span class="sticker st2">🎉</span>
        <span class="sticker st3">🎲</span>
        <span class="sticker st4">🍕</span>
        <span class="sticker st5">✨</span>
      </div>
      <div class="hero-content">
        <div class="logo-mark" aria-hidden="true">✦</div>
        <h1 id="heroTitle" class="hero-title">Decido</h1>
        <p class="hero-tag">Answer a few questions. Get fresh ideas. Pick one together.</p>
        <button class="btn btn-primary btn-hero" id="startBtn" type="button">Start <span aria-hidden="true">→</span></button>
        <p class="hero-note">Takes about 1 minute · No sign-up</p>
        <div class="device-pick" role="group" aria-label="Choose the layout for your device">
          <span class="device-label">Using:</span>
          <button class="device-btn" type="button" data-device="phone" aria-pressed="${state.device === 'phone'}">📱 Phone</button>
          <button class="device-btn" type="button" data-device="laptop" aria-pressed="${state.device === 'laptop'}">💻 Laptop</button>
          <button class="device-btn" type="button" data-device="tablet" aria-pressed="${state.device === 'tablet'}">📲 iPad</button>
        </div>
      </div>
      <div class="hero-chips" aria-hidden="true">
        <span class="float-chip">🎉 Things to do</span>
        <span class="float-chip">🍕 Food</span>
        <span class="float-chip">🎬 Movie night</span>
        <span class="float-chip">💡 Project idea</span>
      </div>
    </section>`);
  node.querySelector('#startBtn').addEventListener('click', beginRun);
  node.querySelectorAll('.device-btn').forEach((btn) => {
    btn.addEventListener('click', () => setDevice(btn.dataset.device, true));
  });
  return node;
}

/* ---------- Questions (screens 2+) ---------- */

// Food adds a cuisine question after the mood. Movie night adds two questions
// (where to watch, genres) after the mood.
function activeQuestions() {
  return QUESTIONS.filter((q) => {
    if (q.movieOnly) return state.answers.category === 'movie';
    if (q.foodOnly) return state.answers.category === 'food';
    return true;
  });
}

function viewQuestion() {
  const qs = activeQuestions();
  const q = qs[state.qIndex];
  const n = state.qIndex + 1;
  const total = qs.length;
  const pct = Math.round((n / total) * 100);

  const node = el(`
    <section class="screen" aria-labelledby="qTitle">
      <div class="topbar">
        <button class="icon-btn" id="backBtn" type="button" aria-label="Go back">←</button>
        <div class="progress-wrap">
          <div class="progress-label"><span>Question ${n} of ${total}</span><span>${pct}%</span></div>
          <div class="progress-track" role="progressbar" aria-valuemin="1" aria-valuemax="${total}" aria-valuenow="${n}" aria-label="Question progress"><span style="width:${pct}%"></span></div>
        </div>
      </div>
      <h2 class="q-title" id="qTitle" tabindex="-1" data-focus>${esc(q.title)}</h2>
      <p class="q-sub">${esc(q.sub)}</p>
      <div class="q-body"></div>
    </section>`);

  node.querySelector('#backBtn').addEventListener('click', goBack);

  const body = node.querySelector('.q-body');
  if (q.type === 'people') fillPeople(body);
  else if (q.type === 'category') fillCategory(body);
  else if (q.type === 'location') fillLocation(body, q);
  else if (q.type === 'choice') fillChoice(body, q);
  else if (q.type === 'multi') fillMulti(body, q);
  else if (q.type === 'cuisine') fillCuisine(body, q);
  else fillText(body, q);

  return node;
}

// Show the picked state for a moment, then move on.
function pickAndAdvance(btn, apply) {
  if (state.locked) return;
  state.locked = true;
  apply();
  btn.classList.add('picked');
  const wait = prefersReducedMotion() ? 0 : 200;
  setTimeout(() => {
    state.locked = false;
    nextQuestion();
  }, wait);
}

function fillPeople(body) {
  const cur = state.answers.people;
  const exact = PEOPLE.slice(0, 6);
  const ranges = PEOPLE.slice(6);
  body.innerHTML = `
    <p class="inline-note">Include yourself in the count.</p>
    <div class="num-grid" role="group" aria-label="Exact number of people">
      ${exact
        .map(
          (p) =>
            `<button type="button" class="num-btn ${cur && cur.label === p.label ? 'picked' : ''}" data-label="${esc(p.label)}"><span class="num">${esc(p.label)}</span><span class="num-cap">${esc(p.caption)}</span></button>`
        )
        .join('')}
    </div>
    <p class="group-label">Or pick a range</p>
    <div class="range-grid" role="group" aria-label="Range of people">
      ${ranges
        .map(
          (p) =>
            `<button type="button" class="range-btn ${cur && cur.label === p.label ? 'picked' : ''}" data-label="${esc(p.label)}"><span class="range-label">${esc(p.label)}</span><span class="range-cap">${esc(p.caption)}</span></button>`
        )
        .join('')}
    </div>`;

  body.querySelectorAll('button[data-label]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = PEOPLE.find((x) => x.label === btn.dataset.label);
      if (!p) return;
      body.querySelectorAll('.picked').forEach((b) => b.classList.remove('picked'));
      pickAndAdvance(btn, () => {
        state.answers.people = { label: p.label, caption: p.caption, chip: p.chip, bucket: p.bucket };
      });
    });
  });
}

function fillCategory(body) {
  const cur = state.answers.category;

  body.innerHTML = `
    <div class="cat-grid" id="catGrid" role="group" aria-label="Type of decision">
      ${CATEGORIES.map(
        (c) =>
          `<button type="button" class="cat-card ${c.value === 'other' ? 'cat-wide' : ''} ${cur === c.value ? 'picked' : ''}" data-cat="${c.value}"><span class="cat-emoji" aria-hidden="true">${c.emoji}</span><span class="cat-label">${esc(c.label)}</span></button>`
      ).join('')}
    </div>
    <div class="other-box" id="otherBox" hidden>
      <label class="field-label" for="topicInput">What are you deciding?</label>
      <textarea id="topicInput" class="text-answer" maxlength="160" placeholder="For example: Which club should we join?"></textarea>
      <div class="btn-row">
        <button class="btn btn-ghost" id="catBackBtn" type="button">Back</button>
        <button class="btn btn-primary" id="topicContinue" type="button" disabled>Continue →</button>
      </div>
    </div>`;

  const grid = body.querySelector('#catGrid');
  const box = body.querySelector('#otherBox');
  const input = body.querySelector('#topicInput');
  const cont = body.querySelector('#topicContinue');

  const showOther = (show, moveFocus) => {
    if (show) {
      grid.hidden = true;
      box.hidden = false;
      if (moveFocus) input.focus();
    } else {
      box.hidden = true;
      grid.hidden = false;
    }
  };

  body.querySelectorAll('.cat-card').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.locked) return;
      const value = btn.dataset.cat;

      if (value === 'other') {
        state.answers.category = 'other';
        body.querySelectorAll('.cat-card').forEach((b) => b.classList.toggle('picked', b === btn));
        showOther(true, true);
        return;
      }

      body.querySelectorAll('.cat-card').forEach((b) => b.classList.remove('picked'));
      pickAndAdvance(btn, () => {
        state.answers.category = value;
        state.answers.customTopic = '';
        if (value !== 'movie') {
          state.answers.movieWhere = '';
          state.answers.movieGenres = [];
        }
      });
    });
  });

  body.querySelector('#catBackBtn').addEventListener('click', () => showOther(false));

  input.value = state.answers.customTopic || '';
  cont.disabled = input.value.trim().length === 0;
  input.addEventListener('input', () => {
    cont.disabled = input.value.trim().length === 0;
  });

  cont.addEventListener('click', () => {
    const v = input.value.trim();
    if (!v) return;
    state.answers.customTopic = v.slice(0, 160);
    nextQuestion();
  });

  if (cur === 'other') showOther(true, false);
}

function fillLocation(body, q) {
  body.innerHTML = `
    <label class="sr-only" for="locationInput">${esc(q.title)}</label>
    <input id="locationInput" class="text-answer text-answer-line" type="text" maxlength="80" autocomplete="off" spellcheck="false" placeholder="For example: Mississauga, Ontario" value="${esc(state.answers.location || '')}">
    <p class="inline-note location-hint">With a city: ideas include real places nearby. Without one: ideas still come, with no specific stores or places.</p>
    <div class="btn-row">
      <button class="btn btn-ghost" id="skipBtn" type="button">Skip</button>
      <button class="btn btn-primary" id="nextBtn" type="button" ${state.answers.location ? '' : 'disabled'}>Continue →</button>
    </div>`;

  const input = body.querySelector('#locationInput');
  const next = body.querySelector('#nextBtn');

  const saveAndNext = () => {
    const v = input.value.trim();
    if (!v) return;
    state.answers.location = v.slice(0, 80);
    nextQuestion();
  };

  input.addEventListener('input', () => {
    next.disabled = input.value.trim().length === 0;
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      saveAndNext();
    }
  });
  next.addEventListener('click', saveAndNext);
  body.querySelector('#skipBtn').addEventListener('click', () => {
    state.answers.location = '';
    nextQuestion();
  });
}

function fillChoice(body, q) {
  const cur = state.answers[q.id];
  body.innerHTML = `
    <div class="options" role="group" aria-label="Answer choices">
      ${q.options
        .map((o) => `<button type="button" class="option-btn ${cur === o ? 'picked' : ''}" data-value="${esc(o)}">${esc(o)}</button>`)
        .join('')}
    </div>`;

  body.querySelectorAll('.option-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      body.querySelectorAll('.option-btn').forEach((b) => b.classList.remove('picked'));
      pickAndAdvance(btn, () => {
        state.answers[q.id] = btn.dataset.value;
      });
    });
  });
}

// Food cuisine: tap one to move on. "Other" opens a box to type a cuisine.
function fillCuisine(body, q) {
  const cur = state.answers.foodCuisine || '';
  const presets = q.options.filter((o) => o !== 'Other');
  const isOther = Boolean(cur) && !presets.includes(cur);
  body.innerHTML = `
    <div class="options options-compact" role="group" aria-label="${esc(q.title)}">
      ${q.options
        .map((o) => `<button type="button" class="option-btn ${cur === o || (o === 'Other' && isOther) ? 'picked' : ''}" data-value="${esc(o)}" aria-pressed="${cur === o || (o === 'Other' && isOther)}">${esc(o)}</button>`)
        .join('')}
    </div>
    <div class="cuisine-other" id="cuisineOther" ${isOther ? '' : 'hidden'}>
      <label class="sr-only" for="cuisineInput">Type the cuisine</label>
      <input id="cuisineInput" class="text-answer text-answer-line" type="text" maxlength="40" autocomplete="off" placeholder="Type a cuisine, e.g. Ethiopian or Peruvian" value="${esc(isOther ? cur : '')}">
      <div class="btn-row">
        <button class="btn btn-primary btn-block" id="cuisineNext" type="button" ${isOther ? '' : 'disabled'}>Continue →</button>
      </div>
    </div>`;

  const otherWrap = body.querySelector('#cuisineOther');
  const input = body.querySelector('#cuisineInput');
  const next = body.querySelector('#cuisineNext');

  const saveOther = () => {
    const v = input.value.trim().slice(0, 40);
    if (!v) return;
    state.answers.foodCuisine = v;
    nextQuestion();
  };

  body.querySelectorAll('.option-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.locked) return;
      if (btn.dataset.value === 'Other') {
        body.querySelectorAll('.option-btn').forEach((b) => b.classList.remove('picked'));
        btn.classList.add('picked');
        otherWrap.hidden = false;
        input.focus();
        return;
      }
      body.querySelectorAll('.option-btn').forEach((b) => b.classList.remove('picked'));
      pickAndAdvance(btn, () => {
        state.answers.foodCuisine = btn.dataset.value;
      });
    });
  });

  input.addEventListener('input', () => {
    next.disabled = input.value.trim().length === 0;
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      saveOther();
    }
  });
  next.addEventListener('click', saveOther);
}

// Movie genres: tap to toggle, up to q.max picks, then Continue.
function fillMulti(body, q) {
  let chosen = Array.isArray(state.answers[q.id]) ? [...state.answers[q.id]] : [];
  body.innerHTML = `
    <div class="options" role="group" aria-label="${esc(q.title)}">
      ${q.options
        .map((o) => `<button type="button" class="option-btn" data-value="${esc(o)}" aria-pressed="false">${esc(o)}</button>`)
        .join('')}
    </div>
    <div class="btn-row">
      <button class="btn btn-primary btn-block" id="multiNext" type="button" disabled>Continue →</button>
    </div>`;

  const next = body.querySelector('#multiNext');
  const paint = () => {
    body.querySelectorAll('.option-btn').forEach((b) => {
      const on = chosen.includes(b.dataset.value);
      b.classList.toggle('picked', on);
      b.setAttribute('aria-pressed', String(on));
    });
    next.disabled = chosen.length === 0;
  };

  body.querySelectorAll('.option-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const v = btn.dataset.value;
      if (chosen.includes(v)) chosen = chosen.filter((x) => x !== v);
      else if (v === 'Surprise us') chosen = [v];
      else {
        chosen = chosen.filter((x) => x !== 'Surprise us');
        chosen.push(v);
        if (chosen.length > q.max) chosen = chosen.slice(-q.max);
      }
      paint();
    });
  });

  next.addEventListener('click', () => {
    if (!chosen.length) return;
    state.answers[q.id] = chosen;
    nextQuestion();
  });

  paint();
}

function fillText(body, q) {
  body.innerHTML = `
    <label class="sr-only" for="avoidInput">${esc(q.title)}</label>
    <textarea id="avoidInput" class="text-answer" maxlength="200" placeholder="${esc(q.placeholder)}"></textarea>
    <div class="btn-row">
      <button class="btn btn-ghost" id="skipBtn" type="button">Skip</button>
      <button class="btn btn-primary" id="nextBtn" type="button">Continue →</button>
    </div>`;

  const input = body.querySelector('#avoidInput');
  input.value = state.answers.avoid || '';

  body.querySelector('#skipBtn').addEventListener('click', () => {
    state.answers.avoid = '';
    nextQuestion();
  });

  body.querySelector('#nextBtn').addEventListener('click', () => {
    state.answers.avoid = input.value.trim().slice(0, 200);
    nextQuestion();
  });
}

function goBack() {
  if (state.screen !== 'question') return;
  if (state.qIndex === 0) {
    state.screen = 'start';
    state.locked = false;
    render();
    return;
  }
  state.qIndex -= 1;
  state.locked = false;
  render();
}

function nextQuestion() {
  if (state.qIndex >= activeQuestions().length - 1) {
    startThinking();
    return;
  }
  state.qIndex += 1;
  state.locked = false;
  render();
}

/* ---------- Screen 3: Thinking + AI call ---------- */

function startThinking() {
  state.reqToken += 1;
  state.screen = 'thinking';
  state.error = null;
  render();
  startThinkTicker();
  fetchIdeas(state.reqToken, false);
}

function startThinkTicker() {
  stopThinkTicker();
  let i = 0;
  const tick = () => {
    const msg = document.getElementById('thinkMsg');
    if (msg) msg.textContent = THINK_LINES[i % THINK_LINES.length];
  };
  tick();
  i = 1;
  thinkTimer = setInterval(() => {
    tick();
    i += 1;
  }, 1600);
}

function stopThinkTicker() {
  if (thinkTimer) {
    clearInterval(thinkTimer);
    thinkTimer = null;
  }
}

function buildPayload() {
  const a = state.answers;
  const cat = CATEGORIES.find((c) => c.value === a.category) || CATEGORIES[4];
  const topic = a.category === 'other' ? a.customTopic.trim() || 'What should we do?' : cat.topic;

  const answers = [
    { question: 'Number of people', answer: a.people ? `${a.people.label} (${a.people.caption})` : 'Not sure yet' },
    { question: 'When', answer: a.when || 'No set time' },
    { question: 'Time available', answer: a.time || 'No limit' },
    { question: 'Budget per person', answer: a.budget || 'Not sure' },
    { question: 'Mood', answer: a.mood || 'Surprise us' },
  ];
  if (a.category === 'food') {
    answers.push({ question: 'Cuisine', answer: a.foodCuisine || 'Anything' });
  }
  if (a.category === 'movie') {
    answers.push({ question: 'Where to watch', answer: a.movieWhere || 'Either' });
    answers.push({ question: 'Genres', answer: a.movieGenres && a.movieGenres.length ? a.movieGenres.join(', ') : 'Surprise us' });
  }
  if (a.avoid) answers.push({ question: 'Things to avoid', answer: a.avoid });

  return {
    topic,
    category: cat.label,
    location: (a.location || '').trim(),
    groupSize: a.people ? a.people.label : 'Not sure yet',
    groupBucket: a.people ? a.people.bucket : 'unknown',
    answers,
    previousTitles: state.ideas.map((i) => i.title),
    count: 4,
  };
}

async function fetchIdeas(token, append) {
  const payload = buildPayload();

  if (append) {
    state.loadingMore = true;
    state.moreError = '';
    render({ keepScroll: true });
  }

  let res = null;
  let data = null;
  try {
    res = await fetch(`${API_BASE}/api/ideas`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    try {
      data = await res.json();
    } catch {
      data = null;
    }
  } catch {
    res = null;
    data = null;
  }

  // A newer request or a reset replaced this one.
  if (token !== state.reqToken) return;

  const ok = res && res.ok && data && Array.isArray(data.ideas) && data.ideas.length > 0;
  if (!ok) {
    const code = data && data.error ? data.error : 'network';
    const message = ERROR_TEXT[code] || ERROR_TEXT.upstream;
    state.loadingMore = false;
    if (append) {
      state.moreError = message;
      render({ keepScroll: true });
    } else {
      stopThinkTicker();
      state.error = message;
      render();
    }
    return;
  }

  const fresh = data.ideas.map((idea, i) => ({ ...idea, id: `idea-${state.batches}-${Date.now()}-${i}` }));
  state.ideas.push(...fresh);
  state.freshIdeaIds = new Set(fresh.map((idea) => idea.id));
  state.batches += 1;
  state.loadingMore = false;
  stopThinkTicker();
  state.screen = 'ideas';
  render({ keepScroll: append });

  if (append) {
    requestAnimationFrame(() => {
      const first = app.querySelector(`[data-id="${fresh[0].id}"]`);
      if (first) first.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
    });
  }
}

function viewThinking() {
  if (state.error) {
    const node = el(`
      <section class="screen thinking">
        <div class="error-panel" role="alert">
          <div class="error-emoji" aria-hidden="true">😅</div>
          <h2 class="think-title" id="errTitle" tabindex="-1" data-focus>We hit a small snag</h2>
          <p class="error-text">${esc(state.error)}</p>
          <div class="btn-row">
            <button class="btn btn-ghost" id="errBack" type="button">Back to questions</button>
            <button class="btn btn-primary" id="errRetry" type="button">Try again</button>
          </div>
        </div>
      </section>`);

    node.querySelector('#errRetry').addEventListener('click', () => {
      state.error = null;
      startThinking();
    });

    node.querySelector('#errBack').addEventListener('click', () => {
      state.reqToken += 1;
      stopThinkTicker();
      state.qIndex = activeQuestions().length - 1;
      state.screen = 'question';
      render();
    });

    return node;
  }

  return el(`
    <section class="screen thinking" aria-labelledby="thinkTitle">
      <div class="thinking-orb" aria-hidden="true">
        <span class="orb-ring"></span>
        <span class="orb-ring r2"></span>
        <span class="orbit"><span>🎲</span></span>
        <span class="orbit o2"><span>💡</span></span>
        <span class="orb-emoji">✨</span>
      </div>
      <h2 class="think-title" id="thinkTitle" tabindex="-1" data-focus>Thinking up ideas…</h2>
      <p class="think-msg" id="thinkMsg" aria-live="polite">Reading your answers…</p>
      <div class="dots" aria-hidden="true"><span></span><span></span><span></span></div>
    </section>`);
}

/* ---------- Screen 4: Ideas ---------- */

function ideaCard(idea, index, order) {
  const loved = state.loved.has(idea.id);
  // Cards that were already on screen (from an earlier batch) do not animate in again.
  const isNew = order >= 0;
  return `
    <article class="idea-card ${loved ? 'loved' : ''} ${isNew ? '' : 'no-in'}" data-id="${idea.id}" style="--i:${isNew ? order : 0}">
      <div class="idea-top">
        <span class="idea-emoji" aria-hidden="true">${esc(idea.emoji || '✨')}</span>
        <button class="love-btn" type="button" data-love="${idea.id}" aria-pressed="${loved}" aria-label="${loved ? `Remove ${esc(idea.title)} from favorites` : `Love ${esc(idea.title)}`}">♥</button>
      </div>
      <h3 class="idea-title">${esc(idea.title)}</h3>
      <p class="idea-pitch">${esc(idea.pitch)}</p>
      <ul class="idea-why">
        ${idea.why.map((w) => `<li><span class="tick" aria-hidden="true">✓</span><span>${esc(w)}</span></li>`).join('')}
      </ul>
      <div class="first-step">
        <span class="fs-label">First step</span>
        <p>${esc(idea.firstStep)}</p>
      </div>
    </article>`;
}

function pickButtonLabel() {
  const n = state.loved.size;
  return n ? `Pick a favorite · ${n} ♥` : 'Pick a favorite';
}

function viewIdeas() {
  const a = state.answers;
  const cat = CATEGORIES.find((c) => c.value === a.category) || CATEGORIES[4];

  const chips = [];
  if (a.people) chips.push(`👥 ${esc(a.people.chip)}`);
  chips.push(`${cat.emoji} ${esc(cat.label)}`);
  if (a.location) chips.push(`📍 ${esc(a.location)}`);
  if (a.when) chips.push(`🗓️ ${esc(a.when)}`);
  if (a.budget) chips.push(`💸 ${esc(a.budget)}`);
  if (a.mood) chips.push(`✨ ${esc(a.mood)}`);
  if (a.category === 'movie' && a.movieWhere) chips.push(`🎬 ${esc(a.movieWhere)}`);
  if (a.category === 'movie' && a.movieGenres && a.movieGenres.length) chips.push(`🎞️ ${esc(a.movieGenres.join(', '))}`);

  const canMore = state.batches < MAX_BATCHES;
  const moreLabel = state.loadingMore
    ? '<span class="spinner" aria-hidden="true"></span> Finding more…'
    : canMore
      ? 'More ideas'
      : 'That is all for now';

  const node = el(`
    <section class="screen" aria-labelledby="ideasTitle">
      <div class="ideas-top">
        <span class="brand-mini"><span class="dot" aria-hidden="true">✦</span>Decido</span>
        <button class="link-btn" id="resetBtn" type="button">Start over</button>
      </div>
      <h2 class="q-title" id="ideasTitle">Ideas made for your group</h2>
      <p class="q-sub">Tap ♥ on the ones you like. Ask for more if none fit.</p>
      <div class="context-chips">${chips.map((c) => `<span class="context-chip">${c}</span>`).join('')}</div>
      <div class="idea-list" id="ideaList">
        ${(() => {
          let n = 0;
          return state.ideas.map((idea, i) => ideaCard(idea, i, state.freshIdeaIds.has(idea.id) ? n++ : -1)).join('');
        })()}
      </div>
      ${state.moreError ? `<p class="more-error" role="alert">${esc(state.moreError)}</p>` : ''}
      <div class="action-bar">
        <button class="btn btn-ghost" id="moreBtn" type="button" ${!canMore || state.loadingMore ? 'disabled' : ''}>${moreLabel}</button>
        <button class="btn btn-primary" id="pickBtn" type="button" ${state.loadingMore ? 'disabled' : ''}>${pickButtonLabel()}</button>
      </div>
    </section>`);

  node.querySelector('#resetBtn').addEventListener('click', startOver);

  node.querySelector('#moreBtn').addEventListener('click', () => {
    if (state.loadingMore || state.batches >= MAX_BATCHES) return;
    fetchIdeas(state.reqToken, true);
  });

  node.querySelector('#pickBtn').addEventListener('click', goPick);

  node.querySelectorAll('.love-btn').forEach((btn) => {
    btn.addEventListener('click', () => toggleLove(btn, node));
  });

  return node;
}

function toggleLove(btn, root) {
  const id = btn.dataset.love;
  const card = btn.closest('.idea-card');
  const nowLoved = !state.loved.has(id);

  if (nowLoved) state.loved.add(id);
  else state.loved.delete(id);

  const title = card ? card.querySelector('.idea-title').textContent : 'this idea';
  btn.setAttribute('aria-pressed', String(nowLoved));
  btn.setAttribute('aria-label', nowLoved ? `Remove ${title} from favorites` : `Love ${title}`);
  if (card) card.classList.toggle('loved', nowLoved);

  const pickBtn = root.querySelector('#pickBtn');
  if (pickBtn) pickBtn.textContent = pickButtonLabel();

  // Replay the heart pop animation on every tap.
  btn.style.animation = 'none';
  void btn.offsetWidth;
  btn.style.animation = '';
}

/* ---------- Screen 5: Pick and vote ---------- */

function pickCandidates() {
  const loved = state.ideas.filter((i) => state.loved.has(i.id));
  return loved.length ? loved : state.ideas;
}

function goPick() {
  if (state.loadingMore) return;
  state.votes = {};
  state.tieIds = [];
  state.screen = 'pick';
  render();
}

function pickItem(idea, index) {
  const count = state.votes[idea.id] || 0;
  return `
    <div class="pick-item ${count > 0 ? 'has-votes' : ''}" data-pick="${idea.id}" style="--i:${index}">
      <div class="pick-head">
        <span class="idea-emoji small" aria-hidden="true">${esc(idea.emoji || '✨')}</span>
        <div class="pick-info">
          <h3>${esc(idea.title)}</h3>
          <p>${esc(idea.pitch)}</p>
        </div>
      </div>
      <div class="pick-foot">
        <span class="vote-count ${count > 0 ? 'has' : ''}" data-count="${idea.id}">${voteText(count)}</span>
        <button class="vote-btn" type="button" data-vote="${idea.id}">Vote +1</button>
      </div>
    </div>`;
}

function viewPick() {
  const candidates = pickCandidates();
  const fromLoved = state.loved.size > 0;

  const node = el(`
    <section class="screen" aria-labelledby="pickTitle">
      <div class="topbar">
        <button class="icon-btn" id="backBtn" type="button" aria-label="Back to ideas">←</button>
        <p class="step-label">Final step</p>
        <button class="link-btn" id="resetBtn" type="button">Start over</button>
      </div>
      <h2 class="q-title" id="pickTitle" tabindex="-1" data-focus>Pick a favorite</h2>
      <p class="q-sub">Pass the phone around. Each person taps <strong>Vote</strong> on their top choice.</p>
      <p class="pick-note">${fromLoved ? `Showing the ${candidates.length} idea${candidates.length === 1 ? '' : 's'} you loved.` : `You did not love any yet, so all ${candidates.length} ideas are in the vote.`}</p>
      <div class="pick-list">
        ${candidates.map((idea, i) => pickItem(idea, i)).join('')}
      </div>
      <p class="notice" id="tieNote" role="status" hidden></p>
      <button class="btn btn-primary btn-block" id="revealBtn" type="button" disabled>Reveal the winner ✨</button>
    </section>`);

  node.querySelector('#backBtn').addEventListener('click', () => {
    state.screen = 'ideas';
    render();
  });
  node.querySelector('#resetBtn').addEventListener('click', startOver);

  const revealBtn = node.querySelector('#revealBtn');
  const tieNote = node.querySelector('#tieNote');

  node.querySelectorAll('.vote-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.vote;
      const count = (state.votes[id] || 0) + 1;
      state.votes[id] = count;
      state.tieIds = [];

      node.querySelectorAll('.pick-item').forEach((p) => p.classList.remove('tied'));
      tieNote.hidden = true;

      const countEl = node.querySelector(`[data-count="${id}"]`);
      if (countEl) {
        countEl.textContent = voteText(count);
        countEl.classList.add('has');
        // Restart the pop animation on every tap, even quick ones.
        countEl.classList.remove('pop');
        void countEl.offsetWidth;
        countEl.classList.add('pop');
      }
      const item = btn.closest('.pick-item');
      if (item) item.classList.add('has-votes');

      const total = Object.values(state.votes).reduce((sum, v) => sum + v, 0);
      revealBtn.disabled = total === 0;
    });
  });

  revealBtn.addEventListener('click', () => {
    const list = pickCandidates();
    const max = Math.max(...list.map((c) => state.votes[c.id] || 0));
    if (max <= 0) return;

    const tops = list.filter((c) => (state.votes[c.id] || 0) === max);
    if (tops.length > 1) {
      state.tieIds = tops.map((t) => t.id);
      node.querySelectorAll('.pick-item').forEach((p) => p.classList.toggle('tied', state.tieIds.includes(p.dataset.pick)));
      tieNote.textContent = 'It is a tie! Give one of the tied ideas one more vote, then reveal again.';
      tieNote.hidden = false;
      return;
    }

    state.winnerId = tops[0].id;
    state.screen = 'winner';
    render();
  });

  return node;
}

/* ---------- Winner ---------- */

function viewWinner() {
  const idea = state.ideas.find((i) => i.id === state.winnerId) || state.ideas[0];
  const css = getComputedStyle(document.documentElement);
  const colors = ['--tangerine', '--amber', '--orange', '--teal', '--berry', '--gold', '--on-strong']
    .map((name) => css.getPropertyValue(name).trim())
    .filter(Boolean);
  const confetti = Array.from({ length: 26 }, (_, i) => {
    const x = (i * 37 + 11) % 100;
    const size = 8 + (i % 4) * 3;
    const delay = -((i * 0.37) % 3.4);
    const duration = 2.8 + (i % 5) * 0.4;
    const radius = i % 3 === 0 ? '50%' : '3px';
    return `<span style="--x:${x}%;--c:${colors[i % colors.length]};--s:${size}px;--br:${radius};--d:${delay}s;--t:${duration}s"></span>`;
  }).join('');

  const node = el(`
    <section class="screen winner" aria-labelledby="winTitle">
      <div class="confetti" aria-hidden="true">${confetti}</div>
      <p class="win-kicker">The group picked</p>
      <h2 class="win-title" id="winTitle" tabindex="-1" data-focus>It is a plan! 🎉</h2>
      <article class="winner-card">
        <span class="winner-emoji" aria-hidden="true">${esc(idea.emoji || '✨')}</span>
        <h3>${esc(idea.title)}</h3>
        <p class="idea-pitch">${esc(idea.pitch)}</p>
        <div class="first-step">
          <span class="fs-label">First step</span>
          <p>${esc(idea.firstStep)}</p>
        </div>
      </article>
      <div class="winner-actions">
        <button class="btn btn-primary btn-block" id="againBtn" type="button">Start over</button>
        <button class="btn btn-ghost btn-block" id="backIdeasBtn" type="button">Back to the ideas</button>
      </div>
    </section>`);

  node.querySelector('#againBtn').addEventListener('click', startOver);
  node.querySelector('#backIdeasBtn').addEventListener('click', () => {
    state.screen = 'ideas';
    render();
  });

  return node;
}

/* ---------- Device layout (Phone / Laptop / iPad) ---------- */

const DEVICES = ['phone', 'tablet', 'laptop'];

function detectDevice() {
  const w = window.innerWidth;
  if (w < 640) return 'phone';
  if (w < 1024) return 'tablet';
  return 'laptop';
}

function loadSavedDevice() {
  try {
    const saved = localStorage.getItem('decido-device');
    return DEVICES.includes(saved) ? saved : null;
  } catch {
    return null;
  }
}

function applyDevice(value) {
  state.device = value;
  document.documentElement.dataset.device = value;
}

function setDevice(value, save) {
  if (!DEVICES.includes(value)) return;
  state.deviceAuto = !save;
  applyDevice(value);
  if (save) {
    try {
      localStorage.setItem('decido-device', value);
    } catch {
      /* private mode: the choice still works for this visit */
    }
  }
  app.querySelectorAll('.device-btn').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.device === value));
  });
}

const savedDevice = loadSavedDevice();
state.deviceAuto = !savedDevice;
applyDevice(savedDevice || detectDevice());

window.addEventListener('resize', () => {
  if (!state.deviceAuto) return;
  const next = detectDevice();
  if (next !== state.device) setDevice(next, false);
});

/* ---------- Startup intro ---------- */

function removeIntro() {
  const intro = document.getElementById('intro');
  if (intro) intro.remove();
}

function playIntro() {
  const intro = document.getElementById('intro');
  if (!intro) return;
  intro.addEventListener('animationend', (event) => {
    if (event.target === intro && event.animationName === 'introOut') removeIntro();
  });
  // Safety net: never let the intro stay on screen.
  window.setTimeout(removeIntro, 4500);
}

playIntro();

/* ---------- Go ---------- */

render();
