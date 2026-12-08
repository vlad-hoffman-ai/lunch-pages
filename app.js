import {parseLocation, unrated, rated, applyVote, poolCounts, orderablePrice, mergeOnConflict, buildPutInit} from "./logic.js";

const OWNER = "vlad-hoffman-ai";
const VOTES_REPO = "lunch-votes";
const API = "https://api.github.com";
const FLUSH_MS = 3000;
const MAX_RETRIES = 3;
const NAMES = {vlad: "Влад", marina: "Марина"};
const CLASS_LABEL = {hot: "Горячее", soup: "Суп", salad_snack: "Салат/закуска"};

const app = document.getElementById("app");
const search = new URLSearchParams(location.search);
const demo = search.get("demo") === "1";
const {user, key} = parseLocation(location.search, location.hash);

const state = {
  catalog: null,
  votes: {vlad: null, marina: null}, // current view of votes (own one includes pending)
  remote: {vlad: null, marina: null}, // last content known on the server
  sha: {vlad: undefined, marina: undefined},
  pending: {},
  tab: "new",
};
let timer = null, flushing = false, statusEl = null;

function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") n.className = v;
    else if (k === "text") n.textContent = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v);
  }
  for (const c of kids) n.append(c);
  return n;
}

function showBlock(text, hint) {
  app.replaceChildren(el("p", {class: "msg block", text}));
  if (hint) app.append(el("p", {class: "msg", text: hint}));
}
const blockAuth = () => showBlock("ссылка без ключа или ключ отозван", "Откройте закладку со ссылкой ещё раз.");

class AuthError extends Error {}

// ---- GitHub API ----
function headers() {
  return {
    "Authorization": "Bearer " + key,
    "Accept": "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
}
const contentsUrl = path => `${API}/repos/${OWNER}/${VOTES_REPO}/contents/${path}`;

function decode(b64) {
  const bin = atob(String(b64).replace(/\s/g, ""));
  return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
}
function checkAuth(res) {
  if (res.status === 401 || res.status === 403) throw new AuthError();
}

// returns {data, sha}; data null for 404 / corrupt JSON
async function getJson(path) {
  if (demo) {
    const res = await fetch(path);
    return {data: res.ok ? await res.json() : null, sha: undefined};
  }
  const res = await fetch(contentsUrl(path), {headers: headers(), cache: "no-store"});
  checkAuth(res);
  if (res.status === 404) return {data: null, sha: undefined};
  if (!res.ok) throw new Error("HTTP " + res.status);
  const body = await res.json();
  let data = null;
  try {
    const parsed = JSON.parse(decode(body.content));
    data = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch { data = null; }
  return {data, sha: body.sha};
}

async function loadVotes(u) {
  const {data, sha} = await getJson(demo ? `demo/votes-${u}.json` : `votes/${u}.json`);
  state.remote[u] = data;
  state.votes[u] = data;
  state.sha[u] = sha;
}

// ---- saving ----
function setStatus(text, err = false) {
  if (!statusEl) return;
  statusEl.textContent = text;
  statusEl.className = "status" + (err ? " err" : "");
}

function scheduleFlush() {
  if (timer || flushing) return;
  timer = setTimeout(() => { timer = null; flush(); }, FLUSH_MS);
}

// keepalive is decided by buildPutInit from the body size only (every save, not just unload)
function putVotes(content) {
  return fetch(contentsUrl(`votes/${user}.json`), buildPutInit({
    headers: headers(), content, sha: state.sha[user], message: "votes: " + user,
  }));
}

async function flush() {
  if (flushing || !Object.keys(state.pending).length) return;
  flushing = true;
  if (timer) { clearTimeout(timer); timer = null; }
  setStatus("сохраняю…");
  const snapshot = {...state.pending};
  try {
    if (demo) {
      state.remote[user] = mergeOnConflict(state.remote[user], snapshot);
    } else {
      let ok = false;
      for (let attempt = 0; attempt <= MAX_RETRIES && !ok; attempt++) {
        const merged = mergeOnConflict(state.remote[user], snapshot);
        const res = await putVotes(merged);
        checkAuth(res);
        if (res.ok) {
          state.remote[user] = merged;
          state.sha[user] = (await res.json()).content.sha;
          ok = true;
        } else if (res.status === 409 || res.status === 422) {
          const {data, sha} = await getJson(`votes/${user}.json`);
          state.remote[user] = data;
          state.sha[user] = sha;
        } else {
          throw new Error("HTTP " + res.status);
        }
      }
      if (!ok) throw new Error("conflict");
    }
    for (const id of Object.keys(snapshot)) {
      if (state.pending[id] === snapshot[id]) delete state.pending[id];
    }
    setStatus(Object.keys(state.pending).length ? "сохраняю…" : "сохранено");
  } catch (e) {
    if (e instanceof AuthError) { blockAuth(); flushing = false; return; }
    setStatus("ошибка сохранения — повторю", true);
  } finally {
    flushing = false;
  }
  if (Object.keys(state.pending).length) scheduleFlush();
}

// ---- UI ----
function vote(item, v) {
  const now = new Date().toISOString();
  state.votes[user] = applyVote(state.votes[user], item.id, v, now);
  state.pending[String(item.id)] = state.votes[user][String(item.id)];
  setStatus("сохраняю…");
  scheduleFlush();
  render();
}

function card(item, current) {
  const photo = typeof item.image === "string" && item.image.startsWith("https://")
    ? el("img", {class: "photo", src: item.image, alt: "", loading: "lazy", referrerpolicy: "no-referrer"})
    : el("div", {class: "ph", "aria-hidden": "true", text: "🍽"});
  const btn = (v, icon, label) => el("button", {
    class: `vote ${v}` + (current === v ? " on" : ""), type: "button",
    "aria-label": label, "aria-pressed": String(current === v), text: icon,
    onclick: () => vote(item, v),
  });
  return el("article", {class: "card"},
    photo,
    el("div", {class: "body"},
      el("h3", {class: "name", text: String(item.name)}),
      el("div", {class: "meta"},
        el("span", {class: "price", text: orderablePrice(item.price, Infinity) ? `${item.price} ₽` : "цена неизвестна"}),
        el("span", {text: String(item.weight || "")}),
        el("span", {text: CLASS_LABEL[item.cls] || ""})),
      el("div", {class: "votes"}, btn("like", "👍", "Нравится"), btn("dislike", "👎", "Не нравится"))));
}

function render() {
  const {catalog, votes} = state;
  const mine = votes[user];
  const c = poolCounts(catalog, votes.vlad, votes.marina);
  const newItems = unrated(catalog, mine);
  const ratedItems = rated(catalog, mine);

  const counters = el("p", {class: "counters"},
    el("span", {}, "горячих ", el("b", {text: String(c[user + "_hot"])}), " из 5, супов ",
      el("b", {text: String(c[user + "_soup"])}), " из 3"),
    el("span", {}, "общих салатов ", el("b", {text: String(c.shared_salad)}), " из 3"));

  const tab = (id, label, n) => el("button", {
    class: "tab", type: "button", role: "tab", "aria-selected": String(state.tab === id),
    text: `${label} (${n})`, onclick: () => { state.tab = id; render(); },
  });
  const tabs = el("div", {class: "tabs", role: "tablist"},
    tab("new", "Новые", newItems.length), tab("rated", "Мои оценки", ratedItems.length));

  const grid = el("div", {class: "grid"});
  if (state.tab === "new") {
    for (const i of newItems) grid.append(card(i, null));
    if (!newItems.length) grid.append(el("p", {class: "empty", text: "Новых блюд нет"}));
  } else {
    for (const r of ratedItems) grid.append(card(r.item, r.vote));
    if (!ratedItems.length) grid.append(el("p", {class: "empty", text: "Оценок пока нет"}));
  }

  statusEl = el("p", {class: "status", role: "status"}, state.pending && Object.keys(state.pending).length ? "сохраняю…" : "");
  app.replaceChildren(el("header", {}, el("h1", {text: NAMES[user]})), counters, tabs, statusEl, grid);
}

async function main() {
  if (!user || (!demo && !key)) return blockAuth();
  try {
    const cat = await getJson(demo ? "demo/catalog.json" : "catalog.json");
    if (!demo && cat.data === null && cat.sha === undefined) {
      return showBlock("ключ не видит данные",
        "У ключа нужен доступ к репозиторию lunch-votes и право Contents: Read and write.");
    }
    if (!cat.data || !Array.isArray(cat.data.items)) throw new Error("catalog");
    state.catalog = cat.data;
    await Promise.all([loadVotes("vlad"), loadVotes("marina")]);
  } catch (e) {
    if (e instanceof AuthError) return blockAuth();
    return showBlock("не удалось загрузить данные", "Обновите страницу чуть позже.");
  }
  render();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flush();
  });
  window.addEventListener("pagehide", () => flush());
}

main();
