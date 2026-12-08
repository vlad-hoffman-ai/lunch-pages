// Pure logic for the rating page (no DOM). Mirrors lunch/select.py readiness/parse_votes.

const RATED_CLASSES = ["hot", "soup", "salad_snack"];

function params(str, prefix) {
  const s = typeof str === "string" ? str : "";
  return new URLSearchParams(s.startsWith(prefix) ? s.slice(1) : s);
}

export function parseLocation(search, hash) {
  const u = params(search, "?").get("u");
  const k = params(hash, "#").get("k");
  return {user: u === "vlad" || u === "marina" ? u : null, key: k || null};
}

// Votes are read only under String(id), the canonical key the page writes; parse_votes
// in Python accepts the same keys only ("012", "1_3", " 14" are ignored on both sides).
function voteOf(votes, item) {
  const rec = votes ? votes[String(item.id)] : null;
  const vote = rec && typeof rec === "object" ? rec.vote : null;
  return vote === "like" || vote === "dislike" ? vote : null;
}

function atOf(votes, item) {
  const at = votes[String(item.id)].at;
  return typeof at === "string" ? at : "";
}

const cmpDesc = (a, b) => (a < b ? 1 : a > b ? -1 : 0);

// An item without `in_stock` (an older catalog copy) counts as in stock.
export function unrated(catalog, votes) {
  return catalog.items
    .filter(i => RATED_CLASSES.includes(i.cls) && i.in_stock !== false
      && voteOf(votes, i) === null)
    .sort((a, b) => cmpDesc(a.first_seen || "", b.first_seen || "") || b.id - a.id);
}

export function rated(catalog, votes) {
  return catalog.items
    .map(item => ({item, vote: voteOf(votes, item)}))
    .filter(r => r.vote !== null)
    .sort((a, b) => {
      const x = atOf(votes, a.item), y = atOf(votes, b.item);
      if (!x !== !y) return x ? -1 : 1; // missing `at` last
      return cmpDesc(x, y) || b.item.id - a.item.id;
    });
}

export function applyVote(votes, id, vote, nowIso) {
  return {...(votes || {}), [String(id)]: {vote, at: nowIso}};
}

// A price that is missing, non-numeric or not positive (0 = unknown in catalog.json) is
// not orderable, as in select.py.
export function orderablePrice(price, maxItem = 500) {
  return Number.isFinite(price) && price > 0 && price <= maxItem;
}

export function catalogMaxItem(catalog) {
  const m = catalog && catalog.max_item;
  return typeof m === "number" && Number.isFinite(m) && m > 0 ? m : 500;
}

export function poolCounts(catalog, votesVlad, votesMarina, maxItem = catalogMaxItem(catalog)) {
  const c = {vlad_hot: 0, vlad_soup: 0, marina_hot: 0, marina_soup: 0, shared_salad: 0};
  for (const i of catalog.items) {
    if (!orderablePrice(i.price, maxItem)) continue;
    const v = voteOf(votesVlad, i) === "like";
    const m = voteOf(votesMarina, i) === "like";
    if (i.cls === "hot" || i.cls === "soup") {
      if (v) c["vlad_" + i.cls]++;
      if (m) c["marina_" + i.cls]++;
    } else if (i.cls === "salad_snack" && v && m) {
      c.shared_salad++;
    }
  }
  return c;
}

export function mergeOnConflict(remote, pending) {
  return {...(remote || {}), ...pending};
}

export const KEEPALIVE_MAX_BYTES = 60000;

// Build fetch init for the contents-API PUT. `keepalive` is set on every save (timer,
// retries and the unload flush) whose serialized body is under KEEPALIVE_MAX_BYTES, so a
// save in flight survives the tab closing. Safe: the `flushing` guard in app.js keeps at
// most one save in flight, so the browser's 64 KiB keepalive quota is never exceeded.
// Bigger bodies are sent without keepalive (the browser would reject them).
export function buildPutInit({headers, content, sha, message}) {
  const bytes = new TextEncoder().encode(JSON.stringify(content));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  const body = {message, content: btoa(bin)};
  if (sha) body.sha = sha;
  const json = JSON.stringify(body);
  const init = {
    method: "PUT",
    headers: {...headers, "Content-Type": "application/json"},
    body: json,
  };
  if (new TextEncoder().encode(json).length < KEEPALIVE_MAX_BYTES) init.keepalive = true;
  return init;
}
