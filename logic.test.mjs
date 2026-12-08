import test from "node:test";
import assert from "node:assert/strict";
import {
  parseLocation, unrated, rated, applyVote, poolCounts, mergeOnConflict, buildPutInit,
} from "./logic.js";

const it = (id, cls, price = 100, first_seen = "2026-11-01") =>
  ({id, name: "n" + id, price, weight: "1", cls, image: "", url: "", first_seen});
const v = (vote, at = "2026-11-02T10:00:00Z") => ({vote, at});

test("parseLocation basics", () => {
  assert.deepEqual(parseLocation("?u=vlad", "#k=abc"), {user: "vlad", key: "abc"});
  assert.deepEqual(parseLocation("?u=marina", "#k=x"), {user: "marina", key: "x"});
});
test("parseLocation unknown/missing u", () => {
  assert.equal(parseLocation("?u=bob", "#k=a").user, null);
  assert.equal(parseLocation("", "").user, null);
  assert.equal(parseLocation("?u=VLAD", "").user, null);
});
test("parseLocation key only from hash, tolerant of prefixes and other params", () => {
  assert.deepEqual(parseLocation("?k=leak&u=vlad", ""), {user: "vlad", key: null});
  assert.deepEqual(parseLocation("u=vlad", "k=abc"), {user: "vlad", key: "abc"});
  assert.deepEqual(parseLocation("?x=1&u=marina", "#a=1&k=t0k&b=2"), {user: "marina", key: "t0k"});
  assert.deepEqual(parseLocation(undefined, undefined), {user: null, key: null});
});

const cat = {updated: "x", items: [
  it(1, "hot", 100, "2026-11-01"), it(2, "soup", 100, "2026-11-05"),
  it(3, "salad_snack", 100, "2026-11-05"), it(4, "dessert", 100, "2026-11-09"),
  it(5, "hot", 100, "2026-11-03"),
]};

test("unrated skips other classes, sorts by first_seen desc then id desc", () => {
  assert.deepEqual(unrated(cat, {}).map(i => i.id), [3, 2, 5, 1]);
});
test("unrated with null / garbage votes", () => {
  assert.deepEqual(unrated(cat, null).map(i => i.id), [3, 2, 5, 1]);
  const votes = {"1": "like", "2": {vote: "maybe"}, "3": null, "5": v("like")};
  assert.deepEqual(unrated(cat, votes).map(i => i.id), [3, 2, 1]);
});
test("unrated hides in_stock false, keeps true and absent; rated/poolCounts ignore the flag", () => {
  const items = [
    {...it(21, "hot"), in_stock: false}, {...it(22, "hot"), in_stock: true}, it(23, "hot"),
    {...it(24, "hot"), in_stock: false},
  ];
  const V = {"24": v("like")};
  assert.deepEqual(unrated({items}, {}).map(i => i.id), [23, 22]);
  assert.deepEqual(rated({items}, V).map(r => r.item.id), [24]);
  assert.equal(poolCounts({items}, V, {}).vlad_hot, 1);
});
test("rated: sorted by at desc, missing at last, then id desc; unknown ids ignored", () => {
  const votes = {
    "1": v("like", "2026-11-02T10:00:00Z"),
    "5": v("dislike", "2026-11-03T10:00:00Z"),
    "2": {vote: "like"},
    "3": {vote: "like"},
    "99": v("like"),
    "4": v("like", "2026-11-01T10:00:00Z"),
    "x": "junk",
  };
  const r = rated(cat, votes);
  assert.deepEqual(r.map(x => x.item.id), [5, 1, 4, 3, 2]);
  assert.equal(r[0].vote, "dislike");
  assert.equal(r[1].vote, "like");
  assert.equal(r[1].item, cat.items[0]);
});
test("rated with null", () => assert.deepEqual(rated(cat, null), []));

test("applyVote is pure", () => {
  const orig = {"1": v("like")};
  const snap = JSON.stringify(orig);
  const out = applyVote(orig, 2, "dislike", "T");
  assert.equal(JSON.stringify(orig), snap);
  assert.deepEqual(out, {"1": v("like"), "2": {vote: "dislike", at: "T"}});
  assert.deepEqual(applyVote(null, 7, "like", "T"), {"7": {vote: "like", at: "T"}});
  assert.deepEqual(applyVote(orig, 1, "dislike", "T")["1"], {vote: "dislike", at: "T"});
});

test("mergeOnConflict", () => {
  const remote = {"1": v("like"), "2": v("like")};
  const pending = {"2": v("dislike", "T"), "3": v("like", "T")};
  const rs = JSON.stringify(remote), ps = JSON.stringify(pending);
  const out = mergeOnConflict(remote, pending);
  assert.deepEqual(out, {"1": v("like"), "2": v("dislike", "T"), "3": v("like", "T")});
  assert.equal(JSON.stringify(remote), rs);
  assert.equal(JSON.stringify(pending), ps);
  assert.deepEqual(mergeOnConflict(null, pending), pending);
});

test("poolCounts 5/3/3 with D1 semantics", () => {
  const items = [];
  const V = {}, M = {};
  let id = 100;
  for (let i = 0; i < 5; i++) { const x = it(++id, "hot"); items.push(x); V[x.id] = v("like"); }
  for (let i = 0; i < 3; i++) { const x = it(++id, "soup"); items.push(x); V[x.id] = v("like"); }
  for (let i = 0; i < 3; i++) { const x = it(++id, "hot"); items.push(x); M[x.id] = v("like"); }
  for (let i = 0; i < 2; i++) { const x = it(++id, "soup"); items.push(x); M[x.id] = v("like"); }
  for (let i = 0; i < 3; i++) { const x = it(++id, "salad_snack"); items.push(x); V[x.id] = v("like"); M[x.id] = v("like"); }
  const c = poolCounts({items}, V, M);
  assert.deepEqual(c, {vlad_hot: 5, vlad_soup: 3, marina_hot: 3, marina_soup: 2, shared_salad: 3});
});
test("poolCounts: other's dislike does not subtract; garbage; price cap; salad needs both", () => {
  const items = [it(1, "hot"), it(2, "hot", 501), it(3, "hot", 500), it(4, "salad_snack"),
    it(5, "salad_snack", 600), it(6, "soup"), it(7, "dessert")];
  const V = {"1": v("like"), "2": v("like"), "3": v("like"), "4": v("like"), "5": v("like"),
    "6": {vote: "yes"}, "7": v("like")};
  const M = {"1": v("dislike"), "4": v("like"), "5": v("like"), "6": null};
  assert.deepEqual(poolCounts({items}, V, M),
    {vlad_hot: 2, vlad_soup: 0, marina_hot: 0, marina_soup: 0, shared_salad: 1});
  assert.deepEqual(poolCounts({items}, V, M, 600).vlad_hot, 3);
  assert.deepEqual(poolCounts({items}, null, undefined),
    {vlad_hot: 0, vlad_soup: 0, marina_hot: 0, marina_soup: 0, shared_salad: 0});
});

test("buildPutInit: keepalive on every save whose body is < 60000 bytes", () => {
  const h = {Authorization: "Bearer x"};
  const small = {"1": v("like", "T")};
  const big = {};
  for (let i = 0; i < 1500; i++) big[i] = v("like", "2026-01-01T00:00:00Z");
  const a = buildPutInit({headers: h, content: small, sha: "s", message: "m"});
  assert.equal(a.keepalive, true); // timer flush and retries too, not only the unload flush
  assert.equal(a.method, "PUT");
  assert.equal(a.headers["Content-Type"], "application/json");
  assert.equal(JSON.parse(a.body).sha, "s");
  assert.deepEqual(JSON.parse(atob(JSON.parse(a.body).content)), small);
  assert.equal("sha" in JSON.parse(buildPutInit({headers: h, content: small, message: "m"}).body), false);
  const bigInit = buildPutInit({headers: h, content: big, message: "m"});
  assert.ok(bigInit.body.length > 60000);
  assert.equal(bigInit.keepalive, undefined);
  // the decision depends only on the size: a leftover `unloading` flag changes nothing
  assert.equal(buildPutInit({headers: h, content: small, message: "m", unloading: false}).keepalive, true);
  assert.equal(buildPutInit({headers: h, content: big, message: "m", unloading: true}).keepalive, undefined);
});

test("buildPutInit: keepalive switches off exactly when the body reaches 60000 bytes", () => {
  const h = {};
  // find the largest content whose body stays under the cap, then one more vote crosses it
  const content = {};
  for (let i = 0; i < 800; i++) content[i] = v("like", "2026-01-01T00:00:00Z"); // ~54 KB body
  let n = 800, init;
  assert.equal(buildPutInit({headers: h, content, message: "m"}).keepalive, true);
  for (;;) {
    content[n] = v("like", "2026-01-01T00:00:00Z");
    init = buildPutInit({headers: h, content, message: "m"});
    if (new TextEncoder().encode(init.body).length >= 60000) break;
    assert.equal(init.keepalive, true);
    n++;
  }
  assert.equal(init.keepalive, undefined);
});

// --- final-review fixes ---------------------------------------------------------------

test("poolCounts: the cap comes from catalog.max_item, 500 when absent or garbage", () => {
  const items = [it(1, "hot", 550)];
  const V = {"1": v("like")};
  assert.equal(poolCounts({items, max_item: 600}, V, {}).vlad_hot, 1);
  assert.equal(poolCounts({items}, V, {}).vlad_hot, 0);
  for (const bad of ["600", 0, -1]) {
    assert.equal(poolCounts({items, max_item: bad}, V, {}).vlad_hot, 0);
    assert.equal(poolCounts({items: [it(1, "hot", 500)], max_item: bad}, V, {}).vlad_hot, 1);
  }
});

test("poolCounts: missing, non-numeric or non-positive price is not orderable (F1)", () => {
  const items = [
    it(1, "hot", 0), {...it(2, "hot"), price: undefined}, {...it(3, "hot"), price: null},
    it(4, "hot", -5), it(5, "hot", "250"), it(6, "hot", NaN), it(7, "hot", 200),
    it(8, "salad_snack", 0), it(9, "soup", Infinity), it(10, "soup", 120),
  ];
  const V = {}, M = {};
  for (const i of items) { V[i.id] = v("like"); M[i.id] = v("like"); }
  assert.deepEqual(poolCounts({items}, V, M),
    {vlad_hot: 1, vlad_soup: 1, marina_hot: 1, marina_soup: 1, shared_salad: 0});
});

test("votes are read only under the canonical id key, like parse_votes (F3)", () => {
  const items = [it(12, "hot"), it(13, "hot"), it(14, "hot")];
  const V = {"012": v("like"), "12": v("dislike"), "1_3": v("like"), " 14": v("like"),
    "\u0661\u0664": v("like")};
  assert.equal(poolCounts({items}, V, {}).vlad_hot, 0);
  assert.deepEqual(rated({items}, V).map(r => [r.item.id, r.vote]), [[12, "dislike"]]);
  assert.deepEqual(unrated({items}, V).map(i => i.id), [14, 13]);
});
