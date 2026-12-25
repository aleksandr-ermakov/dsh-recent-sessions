/**
 * Offline self-check for dsh-recent-sessions.
 *
 * Loads the real client half in a stubbed browser sandbox (no DOM library) and
 * exercises the two pure ingredients plus the manifest:
 *
 *   - rankWorkspaces(): recency ranking, createdAt fallback, subtree rank,
 *     archived / subagent / blank exclusions, path-boundary safety;
 *   - applyGroupOrder(): ordering, ungrouped bucket last, busy-rank interop, and
 *     the idempotence the no-flicker guarantee rests on;
 *   - rowStates(): the four colour states and their priority;
 *   - the flicker contract: the client half contains no timer, and the sorting
 *     effect depends on the Sessions/Workspaces snapshots only.
 *
 * Run: node test/selfcheck.cjs
 */
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const clientPath = path.join(root, "client.js");
const code = fs.readFileSync(clientPath, "utf8");

/* ---------------------------- sandbox ---------------------------------- */

const reactStub = {
  createElement: function () { return null; },
  useSyncExternalStore: function (_subscribe, get) { return get(); },
  useLayoutEffect: function () {},
  useEffect: function () {},
  useState: function (value) { return [value, function () {}]; },
};

let captured = null;
const fakeWindow = {
  localStorage: {
    store: {},
    getItem: function (key) { return this.store[key] === undefined ? null : this.store[key]; },
    setItem: function (key, value) { this.store[key] = String(value); },
  },
  __ModuleLoader__: {
    load: function (entry) { captured = entry; },
  },
};

const sandbox = {
  window: fakeWindow,
  document: {
    documentElement: { lang: "ru" },
    body: null,
    querySelector: function () { return null; },
    head: { appendChild: function () {} },
    createElement: function () { return { dataset: {}, style: {}, remove: function () {} }; },
  },
  navigator: { language: "ru" },
  console: console,
  Symbol: Symbol,
  Object: Object,
  Map: Map,
  Set: Set,
  Date: Date,
  JSON: JSON,
  Number: Number,
  String: String,
  Array: Array,
  Math: Math,
  RegExp: RegExp,
  Error: Error,
  Promise: Promise,
  WeakSet: WeakSet,
};
vm.createContext(sandbox);
vm.runInContext(code, sandbox, { filename: clientPath });

assert.ok(captured !== null, "client half did not register a module");
assert.equal(captured.id, "dsh-recent-sessions");

const mod = captured.factory(function (name) {
  if (name === "react") return reactStub;
  throw new Error("module not available in this sandbox: " + name);
});
assert.equal(mod.name, "dsh-recent-sessions");
assert.deepEqual(Array.from(mod.inject), ["slots", "locale", "contextMenus"]);
assert.equal(typeof mod.apply, "function");
const t = mod.__test;

/* --------------------------- fake elements ----------------------------- */

function el(attrs) {
  const element = {
    attrs: Object.assign({}, attrs || {}),
    style: { order: "" },
    parentElement: null,
    getAttribute: function (name) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
    },
    setAttribute: function (name, value) { this.attrs[name] = String(value); },
    removeAttribute: function (name) { delete this.attrs[name]; },
  };
  return element;
}

/* ------------------------- recency ranking ----------------------------- */

function session(id, updatedAt, extra) {
  return Object.assign({ id: id, updatedAt: updatedAt }, extra || {});
}

const sessions = {
  phase: "ready",
  byId: {
    a: session("a", 100),
    b: session("b", 300),
    c: session("c", 900),
    blank: session("blank", 5000, { blank: true }),
    archived: session("archived", 9000, {}),
    sub: session("sub", 8000, { origin: "subagent" }),
  },
};
const workspaces = {
  phase: "ready",
  archivedSessionIds: ["archived"],
  items: [
    { workspaceId: "w1", path: "C:\\work\\one", createdAt: 1, sessionIds: ["a"] },
    { workspaceId: "w2", path: "C:\\work\\two", createdAt: 1, sessionIds: ["b"] },
    { workspaceId: "w3", path: "C:\\work\\folder", createdAt: 10, sessionIds: ["blank"] },
    { workspaceId: "w4", path: "C:\\work\\folder\\child", createdAt: 1, sessionIds: ["c"] },
    { workspaceId: "w5", path: "C:\\work\\old", createdAt: 7, sessionIds: ["archived", "sub"] },
    { workspaceId: "w6", path: "C:\\work\\folder10", createdAt: 2, sessionIds: [] },
  ],
};
const ranks = t.rankWorkspaces(sessions, workspaces, true);

assert.equal(ranks.get("w1"), 100, "own session recency");
assert.equal(ranks.get("w2"), 300, "own session recency");
assert.equal(ranks.get("w3"), 900, "empty workspace ranks by its active subtree, not createdAt");
assert.equal(ranks.get("w4"), 900, "child keeps its own recency");
assert.equal(ranks.get("w5"), 7, "archived and subagent sessions are ignored, createdAt remains");
assert.equal(ranks.get("w6"), 2, "path boundary: folder10 is not a child of folder");

/* Flat grouping: no nesting in the sidebar, so a parent is not boosted by a
   child that renders as its sibling. */
const flatRanks = t.rankWorkspaces(sessions, workspaces, false);
assert.equal(flatRanks.get("w3"), 10, "flat grouping ranks a parent by its own sessions/createdAt");
assert.equal(flatRanks.get("w4"), 900, "the child keeps its own recency in flat grouping");

/* A three-level chain is boosted bottom-up whatever order the items arrive in. */
const chain = {
  phase: "ready",
  items: [
    { workspaceId: "top", path: "C:\\a", createdAt: 1, sessionIds: [] },
    { workspaceId: "mid", path: "C:\\a\\b", createdAt: 2, sessionIds: [] },
    { workspaceId: "deep", path: "C:\\a\\b\\c", createdAt: 3, sessionIds: ["deepSession"] },
  ],
};
const chainRanks = t.rankWorkspaces(
  { phase: "ready", byId: { deepSession: session("deepSession", 777) } },
  { phase: "ready", items: chain.items.slice().reverse() },
  true
);
assert.equal(chainRanks.get("top"), 777, "the root of a chain climbs through two levels");
assert.equal(chainRanks.get("mid"), 777, "the middle of a chain climbs through one level");

/* An empty workspace with no children falls back to createdAt. */
const lonely = t.rankWorkspaces(
  { phase: "ready", byId: {} },
  { phase: "ready", items: [{ workspaceId: "only", path: "C:\\x", createdAt: 42, sessionIds: [] }] }
);
assert.equal(lonely.get("only"), 42, "empty workspace falls back to createdAt");

/* A blank-only workspace also falls back instead of sorting to the bottom. */
const blankOnly = t.rankWorkspaces(sessions, {
  phase: "ready",
  items: [{ workspaceId: "draft", path: "C:\\draft", createdAt: 1234, sessionIds: ["blank"] }],
});
assert.equal(blankOnly.get("draft"), 1234, "blank draft does not zero the workspace");

/* ISO createdAt is accepted too. */
const isoCreated = t.rankWorkspaces(
  { phase: "ready", byId: {} },
  { phase: "ready", items: [{ workspaceId: "iso", path: "C:\\iso", createdAt: "2026-01-02T03:04:05.000Z", sessionIds: [] }] }
);
assert.equal(isoCreated.get("iso"), Date.parse("2026-01-02T03:04:05.000Z"));

/* --------------------------- group ordering ---------------------------- */

const parent = el({});
function section(id, busy) {
  const node = el(busy === undefined ? {} : { "data-busy-rank": String(busy) });
  node.parentElement = parent;
  node.dataset = { id: id };
  return node;
}
const s4 = section("w4");
const s2 = section("w2");
const s3 = section("w3");
const s1 = section("w1");
const ungrouped = section("");

const entries = [
  { id: "w4", section: s4 },
  { id: "w2", section: s2 },
  { id: "w3", section: s3 },
  { id: "w1", section: s1 },
  { id: "", section: ungrouped },
];

const first = t.applyGroupOrder(entries, ranks);
assert.ok(first > 0, "the first pass must write");
assert.equal(parent.getAttribute("data-rs-root"), "true", "the parent becomes a flex column");
/* w4 900 > w3 900 (tie, DOM order w4 first) > w2 300 > w1 100 > ungrouped */
assert.equal(s4.style.order, "0");
assert.equal(s3.style.order, "1");
assert.equal(s2.style.order, "2");
assert.equal(s1.style.order, "3");
assert.equal(ungrouped.style.order, "4", "the ungrouped bucket stays last");
assert.equal(ungrouped.getAttribute("data-rs-rank"), "4");

/* The no-flicker contract: a repeated pass over unchanged data writes nothing. */
const second = t.applyGroupOrder(entries, ranks);
assert.equal(second, 0, "a repeated pass must not touch the DOM");

/* Busy-rank interop: the optional urgency band outranks recency. */
s1.attrs["data-busy-rank"] = "2";
const third = t.applyGroupOrder(entries, ranks);
assert.ok(third > 0, "a busy-rank change reorders");
assert.equal(s1.style.order, "0", "busy band wins over recency");
assert.equal(s4.style.order, "1");

/* Remove the busy band, everything returns to recency order. */
delete s1.attrs["data-busy-rank"];
t.applyGroupOrder(entries, ranks);
assert.equal(s4.style.order, "0");

/* A single group is never touched (no flex container without siblings). */
const singleParent = el({});
const single = section("w1");
single.parentElement = singleParent;
assert.equal(t.applyGroupOrder([{ id: "w1", section: single }], ranks), 0);

/* Pinned workspaces lead their sibling bucket, even against busy/recency. */
const pinParent = el({});
const pinSection = (id, busy) => {
  const node = el(busy === undefined ? {} : { "data-busy-rank": String(busy) });
  node.parentElement = pinParent;
  return node;
};
const psA = pinSection("pa");
const psB = pinSection("pb");
const psC = pinSection("pc", 9);
const pinEntries = [
  { id: "pa", section: psA },
  { id: "pb", section: psB },
  { id: "pc", section: psC },
];
const pinRanks = new Map([["pa", 500], ["pb", 10], ["pc", 1]]);
assert.ok(t.applyGroupOrder(pinEntries, pinRanks, ["pb"]) > 0, "a pinned workspace writes its lifted order");
assert.equal(psB.style.order, "-9000", "pinned workspace has the lifted negative order");
assert.equal(psC.style.order, "0", "busy unpinned follows after the pinned workspace");
assert.equal(psA.style.order, "1", "recency orders the remaining unpinned workspaces");
assert.equal(t.applyGroupOrder(pinEntries, pinRanks, ["pb"]), 0, "pinned ordering is idempotent");

/* Manual mode leaves host order alone except for pinned workspaces. */
const manualPinParent = el({});
const manualPin = el({});
manualPin.parentElement = manualPinParent;
const manualOther = el({});
manualOther.parentElement = manualPinParent;
const manualPinEntries = [
  { id: "x", section: manualOther },
  { id: "y", section: manualPin },
];
manualOther.style.order = "";
manualPin.style.order = "";
t.applyPinnedWorkspaceOrder(manualPinEntries, ["y"]);
assert.equal(manualPin.style.order, "-9000", "manual mode lifts only the pinned workspace");
assert.equal(manualOther.style.order, "", "manual mode leaves an unpinned workspace alone");
assert.equal(manualPinParent.getAttribute("data-rs-root"), "true", "the pinned bucket becomes flex");

/* Pinned-session manual order and drag math. */
assert.deepEqual([...t.orderPinnedIds(["a", "b", "c"], ["c", "a"])], ["b", "c", "a"], "a new pin leads, saved order follows");
assert.deepEqual([...t.orderPinnedIds(["a", "b"], ["ghost", "a", "a"])], ["b", "a"], "unknown/duplicate saved ids are ignored");
assert.deepEqual([...t.movePinnedId(["a", "b", "c"], "c", "a", true)], ["a", "c", "b"], "drop after");
assert.deepEqual([...t.movePinnedId(["a", "b", "c"], "c", "a", false)], ["c", "a", "b"], "drop before");
assert.deepEqual([...t.movePinnedId(["a", "b"], "a", "a", true)], ["a", "b"], "drop on self is a no-op");
const pickerItems = [
  { workspaceId: "rootA", path: "C:\\work\\a" },
  { workspaceId: "childA", path: "C:\\work\\a\\child" },
  { workspaceId: "rootB", path: "C:\\work\\b" },
  { workspaceId: "childB", path: "C:\\work\\b\\child" },
];
assert.deepEqual([...t.orderedWorkspacePickerIds(pickerItems, ["childA"], { manual: true })],
  ["childA", "rootA", "rootB", "childB"], "a pinned nested workspace leads the pinned-nested tier; unpinned workspaces keep the default order");
assert.deepEqual([...t.orderedWorkspacePickerIds(pickerItems, ["rootB"], { manual: true })],
  ["rootB", "rootA", "childA", "childB"], "pinned root first, then all unpinned in default order");
assert.deepEqual([...t.workspacePickerOrders(pickerItems, ["rootB", "rootA", "childA", "childB"])],
  ["1", "2", "0", "3"], "picker flex orders follow the computed display order");
assert.deepEqual([...t.orderedWorkspacePickerIds(pickerItems, ["childB"], {
  manual: false,
  ranks: new Map([["rootA", 100], ["rootB", 500], ["childA", 300], ["childB", 900]]),
})], ["childB", "rootA", "childA", "rootB"], "pinned nested workspaces sit after pinned roots but before every unpinned workspace");
assert.deepEqual([...t.orderedWorkspacePickerIds(pickerItems, ["childA", "rootB"], { manual: true })],
  ["rootB", "childA", "rootA", "childB"], "pinned roots, then pinned nested, then unpinned default");

/* The pinned panel takes every pinned Session, in saved/new-pin order. */
const pinnedFixture = {
  phase: "ready",
  byId: {
    a: session("a", 100, { title: "Alpha" }),
    b: session("b", 300, { title: "Beta" }),
    c: session("c", 900, { title: "Gamma" }),
  },
};
const pinnedOrder = t.pinnedItems(pinnedFixture, { phase: "ready", pinnedSessionIds: ["c", "a", "ghost"] }, ["a"]);
assert.deepEqual([...pinnedOrder].map(function (item) { return item.id; }), ["c", "a"],
  "all known pinned sessions are shown, missing ones are ignored");
assert.equal(pinnedOrder[0].title, "Gamma");
assert.deepEqual([...t.orderPinnedIds(["a", "b"], ["b"])], ["a", "b"], "a new pin leads a saved order");

/* ------------------------------ states -------------------------------- */

const statuses = new Map([
  ["a", { running: true }],
  ["b", { running: false, completionUnread: true }],
  ["c", { running: false, completionUnread: false, pendingInteraction: { kind: "question" } }],
]);
const states = t.rowStates(sessions, statuses);
assert.equal(states.a, "running");
assert.equal(states.b, "unread");
assert.equal(states.c, "waiting", "waiting on the user outranks everything");
assert.equal(states.archived, null, "an archived session without activity has no colour");
assert.equal(states.blank, undefined, "blank drafts are never coloured");
assert.equal(states.sub, undefined, "subagent sessions are never coloured");

/* Without statuses the session fields are the fallback. */
const fallbackStates = t.rowStates(
  { phase: "ready", byId: { x: session("x", 1, { running: true }), y: session("y", 1, { completed: true }) } },
  null
);
assert.equal(fallbackStates.x, "running");
assert.equal(fallbackStates.y, "unread");

/* The manual "needs follow-up" feature is gone: nothing can produce it. */
assert.equal(code.indexOf("followUp") === -1, true, "no follow-up store remains");
assert.equal(code.indexOf("follow-up") === -1, true, "no follow-up copy remains");
assert.equal(code.indexOf("data-rs-state=\"followup\"") === -1, true, "no follow-up colour rule remains");
assert.equal(code.indexOf("rs-recent-dot") === -1, true, "the old per-row status circle is gone");
assert.ok(code.indexOf("rs-recent-slot") !== -1, "each Recent row has a leading status cell");
assert.ok(code.indexOf("paintRecentRowStatus") !== -1, "each row's marker is repainted on every pass");
assert.equal(code.indexOf("data-rs-recent-status") === -1, true, "no aggregate marker sits in the group header");
assert.equal(code.indexOf("paintRecentStatus") === -1, true, "the header aggregate was removed");
assert.ok(code.indexOf("rs-dot-spinner") !== -1, "rows have the host's running spinner");
assert.ok(code.indexOf("rs-state-dot-spin") !== -1, "the spinner rotates like the host one");
assert.ok(code.indexOf("rs-state-dot-dash") !== -1, "the spinner arc breathes like the host one");
assert.equal(code.indexOf("session.row.leading") === -1, true, "the leading-slot dot registration is gone");
assert.equal(code.indexOf("session.menu.item") === -1, true, "the menu item registration is gone");

/* ----------------------------- recent group --------------------------- */

const recentFixture = {
  phase: "ready",
  byId: {
    a: session("a", 100, { title: "Alpha" }),
    b: session("b", 300),
    c: session("c", 900, { title: "  Gamma  " }),
    blank: session("blank", 5000, { blank: true, title: "draft" }),
    archived: session("archived", 9000, { title: "Old" }),
    sub: session("sub", 8000, { origin: "subagent", title: "Sub" }),
    idle: session("idle", 0, { title: "Never" }),
  },
};
const recentWorkspaces = { phase: "ready", archivedSessionIds: ["archived"], items: [] };
const recent = t.recentSessions(recentFixture, recentWorkspaces, 2);
assert.equal(recent.length, 2, "the limit is applied");
assert.deepEqual([...recent].map(function (item) { return item.id; }), ["c", "b"], "newest first, archived/blank/subagent/idle excluded");
assert.equal(recent[0].title, "Gamma", "the title is trimmed");
assert.equal(recent[1].title, "b", "a session without a title falls back to its id");

const withoutLimit = t.recentSessions(recentFixture, recentWorkspaces, 0);
assert.equal(withoutLimit.length, 3, "an empty limit falls back to the default");
assert.equal(withoutLimit[0].id, "c");

/* Paging: five rows initially and five more per "show more" batch. */
const manyFixture = { phase: "ready", byId: {} };
for (let i = 1; i <= 12; i += 1) manyFixture.byId["s" + i] = session("s" + i, 13000 - i * 100, { title: "S" + i });
const firstPage = t.recentSessions(manyFixture, { phase: "ready", items: [] });
assert.equal(firstPage.length, 5, "the initial Recent page is five rows");
assert.deepEqual([...firstPage].map(function (item) { return item.id; }), ["s1", "s2", "s3", "s4", "s5"]);
const secondPage = t.recentSessions(manyFixture, { phase: "ready", items: [] }, 10);
assert.equal(secondPage.length, 10, "one show-more batch adds five rows");
assert.equal(secondPage[9].id, "s10");
const allSessions = t.recentSessions(manyFixture, { phase: "ready", items: [] }, Infinity);
assert.equal(allSessions.length, 12, "an unlimited limit exposes every eligible session");
assert.equal(t.recentVisibleLimit(0), 5, "no batches means the initial five");
assert.equal(t.recentVisibleLimit(1), 10, "one batch adds five");
assert.equal(t.recentVisibleLimit(3), 20, "batches accumulate five at a time");

/* Recent is a pure view: it never consumes or mutates the session list. */
assert.equal(recentFixture.byId.c.title, "  Gamma  ", "selection does not rewrite the snapshot");

/* Ages are localized through the host's workspace time templates (NNmin/NNh/NNd/NNmo/NNy). */
assert.equal(t.timeText(Date.now(), Date.now()), "сейчас");
assert.equal(t.timeText(Date.now() - 5 * 60000, Date.now()), "5мин");
assert.equal(t.timeText(Date.now() - 3 * 3600000, Date.now()), "3h");
assert.equal(t.timeText(Date.now() - 2 * 86400000, Date.now()), "2d");
assert.equal(t.timeText(Date.now() - 40 * 86400000, Date.now()), "1mo");
assert.equal(t.timeText(Date.now() - 400 * 86400000, Date.now()), "1y");
assert.equal(t.timeText(0, Date.now()), "");

/* Each row's leading marker mirrors the host session row. */
assert.equal(t.recentRowStatusKind("running"), "ongoing");
assert.equal(t.recentRowStatusKind("waiting"), "warning");
assert.equal(t.recentRowStatusKind("unread"), "done");
assert.equal(t.recentRowStatusKind(null), "", "idle sessions leave the leading cell empty");
assert.equal(t.recentRowStatusKind(undefined), "");

/* Reveal walks the path-nested Workspace chain, nearest ancestor first. */
const ancestorsFixture = [
  { workspaceId: "top", path: "C:\\a" },
  { workspaceId: "mid", path: "C:\\a\\b" },
  { workspaceId: "deep", path: "C:\\a\\b\\c" },
  { workspaceId: "sibling", path: "C:\\a\\b10" },
];
assert.deepEqual([...t.workspaceAncestors(ancestorsFixture, "deep")], ["mid", "top"]);
assert.deepEqual([...t.workspaceAncestors(ancestorsFixture, "top")], []);
assert.deepEqual([...t.workspaceAncestors(ancestorsFixture, "sibling")], ["top"], "the path boundary is separator-aware");

/* --------------------------- order setting ---------------------------- */

/* Recency ordering is allowed only for the view's "updated" order. */
assert.equal(t.viewOrderIsManual(), false, "missing view state means DSH's default (updated)");
fakeWindow.localStorage.setItem("dsh.workspace.view.v5", JSON.stringify({ groupBy: "workspace-tree", orderBy: "manual" }));
assert.equal(t.viewOrderIsManual(), true, "manual view order is detected");
fakeWindow.localStorage.setItem("dsh.workspace.view.v5", JSON.stringify({ groupBy: "workspace-tree", orderBy: "updated" }));
assert.equal(t.viewOrderIsManual(), false);
fakeWindow.localStorage.setItem("dsh.workspace.view.v5", "{not json");
assert.equal(t.viewOrderIsManual(), false, "unreadable view state falls back to the default");
fakeWindow.localStorage.setItem("dsh.workspace.view.v5", JSON.stringify({ orderBy: "manual" }));

/* Switching to manual removes every trace of this plugin's ordering. */
const manualParent = el({ "data-rs-root": "true" });
const manualSection = el({ "data-rs-rank": "0" });
manualSection.parentElement = manualParent;
manualSection.style.order = "0";
const manualEntries = [{ id: "w1", section: manualSection }];
assert.ok(t.clearOrder(manualEntries) > 0, "the manual switch writes removals");
assert.equal(manualSection.style.order, "", "the flex order is removed");
assert.equal(manualSection.getAttribute("data-rs-rank"), null, "the rank marker is removed");
assert.equal(manualParent.getAttribute("data-rs-root"), null, "the forced flex container is released");
assert.equal(t.clearOrder(manualEntries), 0, "a repeated clear writes nothing");

/* --------------------------- flicker contract ------------------------- */

assert.equal(/setTimeout|setInterval|requestAnimationFrame/.test(code), false, "no timers: the pass is synchronous");
const statusHookUses = (code.match(/useSessionStatus/g) || []).length;
assert.equal(statusHookUses, 1, "the status feed is subscribed in exactly one place");
const sortEffect = code.slice(code.indexOf("layout(function () {"), code.indexOf("}, [sessions, workspaces]);"));
assert.ok(sortEffect.indexOf("sortNow()") !== -1, "the ordering effect calls sortNow");
assert.equal(/useSessionStatus|statuses/.test(sortEffect), false, "the ordering effect never reads statuses");
assert.equal(/sortNow|applyGroupOrder/.test(code.slice(code.indexOf("runtime.statuses = statuses;"), code.indexOf("}, [statuses, sessions]);"))), false, "the colour effect never reorders");
const displayNone = code.match(/display:none/g) || [];
assert.equal(displayNone.length, 11, "display:none only in the plugin's own recent/pinned rules");
assert.ok(code.indexOf('.rs-recent[data-collapsed="true"] .rs-recent-list{display:none}') !== -1, "display:none collapses the plugin's own recent list");
assert.ok(code.indexOf('.rs-recent-row:hover .rs-recent-time{display:none}') !== -1, "the age label hides on hover like the host row");
assert.ok(code.indexOf(".rs-recent-show{flex:none;display:none") !== -1, "the reveal action is hidden until hover");
assert.ok(code.indexOf(".rs-recent-manual{display:none") !== -1, "the manual-order badge is hidden while recency sorting is on");
assert.ok(code.indexOf("@media (hover:none){.rs-recent-show{display:inline-flex}.rs-recent-row .rs-recent-time{display:none}}") !== -1, "touch devices keep the reveal action visible");
assert.ok(code.indexOf(".rs-recent-chevron{display:none") !== -1, "the expand triangle is hidden until hover");
assert.ok(code.indexOf(".rs-recent-head:hover .rs-recent-history{display:none}") !== -1, "hover swaps the history icon for the triangle");
assert.ok(code.indexOf(".rs-recent-head:hover .rs-recent-chevron{display:inline-flex}") !== -1, "hover reveals the expand triangle");
assert.equal(code.indexOf("data-rs-recent-hidden") === -1, true, "host rows are never hidden by the recent group");
assert.ok(code.indexOf("rs-recent-show") !== -1, "recent rows carry the reveal action");
assert.ok(code.indexOf('width="16" height="16" viewBox="0 0 16 16"') !== -1, "the reveal icon uses the host 16px grid");
assert.ok(code.indexOf('stroke-width="1" stroke-linecap="butt" stroke-linejoin="miter"') !== -1, "the reveal icon has crisp 1px unrounded lines");
assert.ok(code.indexOf('d="M2 4.5H8M2 8.5H7M2 12.5H8"') !== -1, "the top and bottom bars extend further right than the middle one");
assert.ok(code.indexOf('d="M14 8.5H9.5M12.5 5.5L9.5 8.5L12.5 11.5"') !== -1, "the mirrored arrow points left");
assert.ok(code.indexOf("shape-rendering=\"crispEdges\"") === -1, "the reveal icon uses smooth vector strokes, not crispEdges");
assert.ok(code.indexOf("M8.13,10.75H2.75") === -1, "the thick Google Symbols filled glyph is gone");
assert.ok(code.indexOf("M3 3v10") === -1, "the old hand-drawn reveal glyph is gone");
assert.ok(code.indexOf("revealSessionInTree") !== -1, "the reveal action expands the owning group before scrolling");
assert.ok(code.indexOf("workspaceAncestors") !== -1, "nested groups are expanded through the path chain");
assert.ok(code.indexOf("rs-reveal-flash") !== -1, "the revealed host row is flashed");
assert.ok(code.indexOf("row.focus()") !== -1, "the revealed tree row receives focus");
assert.ok(code.indexOf("openSession(sessionId)") !== -1, "the revealed tree row is selected (opened) too");
assert.ok(code.indexOf("data-rs-recent-manual") !== -1, "the header exposes a manual-order badge");
assert.ok(code.indexOf("paintRecentManual") !== -1, "the badge follows the view order setting");
assert.ok(code.indexOf('"recent.manual.badge"') !== -1, "the badge text is localized");
assert.ok(code.indexOf('"recent.manual.hint"') !== -1, "the badge hint is localized");
assert.ok(code.indexOf("rs-recent-history") !== -1, "the section uses the supplied history icon");
assert.ok(code.indexOf("rs-recent-leading") !== -1, "both leading glyphs share one 16px slot");
assert.ok(code.indexOf("border-radius:var(--dsw-radius-md,8px);background:transparent") !== -1, "the header hover matches the host row radius");
assert.ok(code.indexOf('.rs-recent[data-collapsed="true"] .rs-recent-chevron{transform:rotate(0)}') !== -1, "the triangle points right when the section is collapsed");
assert.ok(code.indexOf('"recent.reveal"') !== -1, "the reveal label is localized");
assert.ok(code.indexOf('setAttribute("role", "button")') !== -1, "recent rows are containers so they can hold the reveal button");

/* The virtual group lives above the host groups and only where groups exist. */
assert.ok(code.indexOf('"data-rs-recent"') !== -1, "the recent section marks its own DOM");
assert.ok(code.indexOf(".rs-recent{order:-10000") !== -1, "the recent group is ordered above every workspace group");
assert.ok(code.indexOf("RECENT_PAGE = 5") !== -1, "the recent group starts with five rows");
assert.equal(code.indexOf("RECENT_WINDOW_MS") === -1, true, "the rolling 24h window was replaced by pagination");
assert.ok(code.indexOf("rs-recent-footer") !== -1, "the Recent list has a footer");
assert.ok(code.indexOf("rs-recent-more") !== -1, "the footer has a show-more action");
assert.ok(code.indexOf("rs-recent-collapse") !== -1, "the footer has a collapse action");
assert.ok(code.indexOf('"recent.more"') !== -1, "the show-more label is localized");
assert.ok(code.indexOf('"recent.collapse"') !== -1, "the collapse label is localized");
assert.ok(code.indexOf("runtime.recentExtra += 1") !== -1, "show-more adds one batch");
assert.ok(code.indexOf("runtime.recentExtra = 0") !== -1, "collapse returns to the initial five");
assert.ok(code.indexOf("recentVisibleLimit") !== -1, "visible rows are derived from the batch count");
assert.ok(code.indexOf('.rs-recent[data-collapsed="true"] .rs-recent-footer{display:none}') !== -1, "the footer hides with the collapsed list");
assert.ok(code.indexOf("recentCollapsed") !== -1, "the collapsed state exists");
assert.ok(code.indexOf("aria-expanded") !== -1, "the header exposes its expanded state");
assert.ok(code.indexOf("if (entries.length === 0) { removeRecent(); return 0; }") !== -1, "no group sections, no recent group");
assert.ok(code.indexOf("data-rs-recent-owner") !== -1, "the section carries an owner token");
assert.ok(code.indexOf("existingRecentNodes") !== -1, "duplicate sections are deduplicated on every pass");
assert.equal(code.indexOf("rs-recent-dot") === -1, true, "recent rows have no status circle");
assert.ok(code.indexOf("rs-recent-slot") !== -1, "recent rows keep the host's 16px leading cell");
assert.equal(code.indexOf("rs-recent-row::before") === -1, true, "the spacer pseudo-element was replaced by the real slot");
assert.ok(code.indexOf("ensureRecent()") !== -1, "a missing Recent section is recovered on the colour pass");
assert.ok(code.indexOf("function ensureRecent()") !== -1, "the recovery is idempotent and leaves a live section alone");
assert.ok(code.indexOf("briefly reports loading") !== -1, "transient loading does not remove the section");
assert.ok(code.indexOf('data-current="true"') !== -1, "the open session row is marked like the main list");
assert.ok(code.indexOf("data-conversation-session") !== -1, "the current session is read from the conversation hook");
assert.ok(code.indexOf("height:32px") !== -1, "recent rows use the host row height");
assert.ok(code.indexOf("font-size:14px") !== -1, "recent titles use the host title size");
assert.ok(code.indexOf("dsh.workspace.view.") !== -1, "the view store key is known");
assert.ok(code.indexOf("viewOrderIsManual()") !== -1, "the sort pass consults the view order setting");
assert.ok(code.indexOf("clearOrder(groups)") !== -1, "manual order releases the plugin's ordering");

/* The section title is localized through the host locale namespace. */
assert.ok(code.indexOf('var NS = "recent-sessions"') !== -1, "the locale namespace is declared");
assert.ok(code.indexOf("ctx.locale.register(NS") !== -1, "dictionaries register with the host locale service");
assert.ok(code.indexOf("ctx.locale.subscribe") !== -1, "a language switch relabels the section");
assert.ok(code.indexOf('translate("recent.title")') !== -1, "the header label goes through translate()");
assert.ok(code.indexOf("locale: NS") === -1, "the renderless overlay needs no locale registration option");

/* The running colour is the chat's own "deep diving" status colour. */
assert.ok(code.indexOf("--dsw-alias-label-deep-diving") !== -1, "running uses the deep-diving status token");
assert.equal(code.indexOf("--dsw-alias-state-business-primary") === -1, true, "running no longer uses the plain business blue");

/* ... and it shimmers with the chat's own sweep parameters. */
assert.ok(code.indexOf("--dsw-alias-label-deep-diving-shimmer") !== -1, "shimmer uses the deep-diving shimmer token");
assert.ok(code.indexOf("@keyframes rs-running-shimmer") !== -1, "the sweep keyframes are present");
assert.ok(code.indexOf("animation:rs-running-shimmer 1.5s steps(48,end) .3s infinite") !== -1, "the sweep copies the host timing");
assert.ok(code.indexOf("prefers-reduced-motion") !== -1, "reduced motion disables the sweep");
assert.ok(code.indexOf("background-clip:text") !== -1, "the sweep is clipped to the title text");

/* ----------------------------- manifest ------------------------------- */

const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
assert.equal(manifest.name, "dsh-recent-sessions");
assert.equal(manifest.dsh.bundle.patch, "./cordis.patch.yml");
assert.equal(manifest.dsh.client.platform, "web");
assert.ok(manifest.files.indexOf("client.js") !== -1);
assert.ok(manifest.exports["./locale/*.json"] !== undefined);
assert.ok(manifest.exports["./icon"] !== undefined);

const patch = fs.readFileSync(path.join(root, "cordis.patch.yml"), "utf8");
assert.ok(patch.indexOf("id: recent-sessions") !== -1);
assert.ok(patch.indexOf("name: dsh-recent-sessions") !== -1);

for (const locale of ["en", "ru"]) {
  const doc = JSON.parse(fs.readFileSync(path.join(root, "locale", locale + ".json"), "utf8"));
  assert.equal(typeof doc.meta.title, "string");
  assert.ok(doc.meta.title.length > 3);
  assert.ok(doc.meta.description.length > 20);
}

const icon = fs.readFileSync(path.join(root, "icon.svg"), "utf8");
assert.ok(icon.indexOf("<svg") === 0);
assert.ok(icon.indexOf('viewBox="0 0 36 36"') !== -1);
assert.ok(icon.indexOf("<script") === -1);

const host = fs.readFileSync(path.join(root, "index.js"), "utf8");
assert.ok(/export function apply\(\)/.test(host));

/* Pinned sessions + pinned workspaces contract (static, no DOM library). */
assert.ok(code.indexOf("function pinnedNow") !== -1, "the pinned panel has its own pass");
assert.ok(code.indexOf("function pinnedRow") !== -1, "pinned rows are built like Recent rows");
assert.ok(code.indexOf('data-rs-pinned="true"') !== -1, "the pinned panel marks its own root");
assert.ok(code.indexOf("PINNED_COLLAPSED_KEY") !== -1, "the pinned panel remembers its collapsed state");
assert.ok(code.indexOf("PINNED_ORDER_KEY") !== -1, "the pinned session order is persisted");
assert.ok(code.indexOf("PINNED_WORKSPACES_KEY") !== -1, "pinned workspace ids are persisted");
assert.ok(code.indexOf("draggable") !== -1, "pinned rows are draggable");
assert.ok(code.indexOf("decorateWorkspaceHeaders") !== -1, "workspace headers get the resting pin indicator");
assert.ok(code.indexOf("data-rs-workspace-pinned-indicator") !== -1, "a pinned workspace shows a resting pin");
assert.ok(code.indexOf('[class*="_projectRow"]:hover .rs-workspace-pin-indicator{display:none}') !== -1, "the resting pin hides while the row hover actions are shown");
assert.ok(code.indexOf("registerWorkspacePinMenu") !== -1, "workspace pin is registered as a context menu entry");
assert.ok(code.indexOf('id: "recent-sessions.workspace.pin"') !== -1, "the workspace pin menu contribution has a unique id");
assert.ok(code.indexOf('target: "workspace"') !== -1, "the pin entry targets workspace rows");
assert.ok(code.indexOf('icon: { key: pinned ? "workspace.unpin" : "workspace.pin" }') !== -1, "the menu entry uses the host pin icons");
assert.ok(code.indexOf('button.className = "rs-workspace-pin"') === -1, "workspace pin is not a row action button");
assert.ok(code.indexOf("decorateWorkspacePicker") !== -1, "the workspace picker is reordered");
assert.ok(code.indexOf("orderedWorkspacePickerIds") !== -1, "picker order separates root and nested workspaces");
assert.ok(code.indexOf("workspaceBusyRanks") !== -1, "picker order follows the sidebar busy-rank decoration");
assert.ok(code.indexOf("recordsTouchPicker") !== -1, "the observer notices picker portals");
assert.ok(code.indexOf("applyPinnedWorkspaceOrder") !== -1, "manual view order only lifts pinned workspaces");
assert.ok(code.indexOf('"pinned.pinWorkspace"') !== -1, "workspace pin labels are localized");
assert.ok(code.indexOf('"pinned.unpinWorkspace"') !== -1, "workspace unpin labels are localized");
assert.ok(code.indexOf(".rs-pinned{order:-20000}") !== -1, "pinned panel sits above Recent and pinned groups");
assert.ok(code.indexOf("PINNED_GROUP_ORDER_BASE = -9000") !== -1, "pinned groups sit after Recent but before ordinary groups");
assert.ok(code.indexOf('ROOT_ATTR') !== -1 && code.indexOf("border-bottom") !== -1, "the Recent section carries the separator line above the workspace groups");
assert.ok(code.indexOf("translateTime") !== -1, "time labels use the host workspace locale binding");
assert.ok(code.indexOf("time.minutes") !== -1, "time labels ask for the host time bucket templates");
assert.ok(code.indexOf("primitives.relativeTime") !== -1, "time bucketing uses the host relativeTime helper when available");

/* A view switch may insert a whole subtree; its sections are not separate records. */
const unrelated = { nodeType: 1, closest: () => null, getAttribute: () => null, querySelector: () => null };
assert.equal(t.elementInSidebar(unrelated), false, "an unrelated node is not a sidebar mutation");
const containerWithGroups = {
  nodeType: 1, closest: () => null, getAttribute: () => null,
  querySelector: (selector) => selector.indexOf("_groupSection") !== -1 ? {} : null,
};
assert.equal(t.elementInSidebar(containerWithGroups), true, "a container holding group sections counts as sidebar content");
const containerWithHeader = {
  nodeType: 1, closest: () => null, getAttribute: () => null,
  querySelector: (selector) => selector.indexOf("workspace:") !== -1 ? {} : null,
};
assert.equal(t.elementInSidebar(containerWithHeader), true, "a container holding a workspace header counts as sidebar content");

console.log("dsh-recent-sessions self-check: OK");
