/**
 * dsh-recent-sessions - client half.
 *
 * Three sidebar behaviours, nothing else:
 *
 *   1. RECENCY ORDER - DSH already sorts the sessions INSIDE a workspace group
 *      by `updatedAt`, but the groups themselves follow the workspace registry
 *      (creation) order. Every group is ranked by the freshest `updatedAt`
 *      among its own sessions and gets a flex `order`: an empty workspace falls
 *      back to its `createdAt`, and in workspace-tree grouping a parent also
 *      counts the freshest session of its descendants, so an active subtree
 *      rises as one block. The store, native pins and archive state are never
 *      touched.
 *
 *   2. STATE COLOURS - a session row's title is tinted while it is running
 *      (the chat's "deep diving" colour with the same shimmer), finished-unopened
 *      (green) or waiting for the user (amber).
 *
 *   3. RECENT GROUP - a virtual "Recent" group above every workspace group in
 *      the grouped and tree views: the five freshest sessions across all
 *      workspaces, collapsible, one click away. It is plugin-owned DOM, and the
 *      same rows stay visible inside their own workspace groups.
 *
 * The ordering pass is SYNCHRONOUS and separated from the status feed:
 *
 *   - it subscribes to the Sessions and Workspaces snapshots only; the status
 *     subscription lives in its own effect and only repaints colours;
 *   - a status-only snapshot change may re-run the pass, but it writes nothing
 *     because every `order` value is compared with the DOM before it is set;
 *   - it runs in a layout effect, i.e. before the browser paints the commit
 *     that changed the list;
 *   - when the host re-creates group elements without a store change, the
 *     sidebar MutationObserver re-applies the cached order in its microtask,
 *     still before the next paint;
 *   - it never hides a row, never adds a control and writes an `order` value
 *     only when that value actually differs, so a repeated pass is invisible.
 *
 * This is the fix for the "the session tree flickers" behaviour of the
 * plugin this one is derived from: there the sort pass was re-scheduled by
 * every status update and repainted the list hundreds of milliseconds after
 * the host had already painted it.
 */
(() => {
  try {
    window.__ModuleLoader__.load({
      id: "dsh-recent-sessions",
      factory: (require) => {
        var module = { exports: {} };
        var exports = module.exports;
        Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

        var react = require("react");

        var HEADER_PREFIX = "workspace:";
        var SESSION_PREFIX = "session:";
        var SECTION_TOKEN = "_groupSection";
        var ROOT_ATTR = "data-rs-root";
        var RANK_ATTR = "data-rs-rank";
        var STATE_ATTR = "data-rs-state";
        var BUSY_RANK_ATTR = "data-busy-rank";
        var CSS_ID = "dsh-recent-sessions/css";
        var RECENT_LIMIT = 5;
        var RECENT_COLLAPSED_KEY = "dsh.recent-sessions.recentCollapsed.v1";
        /* The workspace browser's own view state ("Updated" / "Manual"), written
           by its persisted client store. */
        var VIEW_STORE_PREFIX = "dsh.workspace.view.";
        /* Identifies the nodes of this exact module instance, so a hot reload can
           adopt or drop the section another generation left behind instead of
           stacking a second (third, ...) copy of it. */
        var OWNER_ATTR = "data-rs-recent-owner";
        var OWNER_TOKEN = "rs-" + Math.random().toString(36).slice(2, 10) + "-" + Date.now().toString(36);

        var NS = "recent-sessions";

        /* The visible "Recent" copy is localized: the host locale dictionary is
           preferred and the page language is only the fallback. */
        var EN = {
          "recent.title": "Recent",
          "recent.aria": "Recent sessions",
          "recent.now": "now",
          "recent.minute": "m",
          "recent.hour": "h",
          "recent.day": "d",
          "recent.status.running": "Running",
          "recent.status.waiting": "Waiting for you",
          "recent.status.unread": "Unread",
        };
        var RU = {
          "recent.title": "Недавние",
          "recent.aria": "Недавние сессии",
          "recent.now": "сейчас",
          "recent.minute": "м",
          "recent.hour": "ч",
          "recent.day": "д",
          "recent.status.running": "Выполняется",
          "recent.status.waiting": "Ждёт вашего ответа",
          "recent.status.unread": "Есть непрочитанные",
        };

        var CSS = [
          "[" + ROOT_ATTR + '="true"]{display:flex;flex-direction:column}',
          "[" + ROOT_ATTR + '="true"]>*{flex:0 0 auto}',
          /* Running borrows the chat's "Глубокое размышление" status look: the same
             base/shimmer tokens and the same 1.5 s stepped sweep. The sweep is a
             two-layer background clipped to the text, so the host row keeps its DOM
             and the title stays selectable. */
          '[' + STATE_ATTR + '="running"]{--rs-running:var(--dsw-alias-label-deep-diving,var(--dsw-static-deepseek-400,#4f8ef7));--rs-shimmer:var(--dsw-alias-label-deep-diving-shimmer,var(--dsw-static-blue-300,#93c5fd))}',
          '[' + STATE_ATTR + '="running"] [class*="_title"],.rs-recent-row[' + STATE_ATTR + '="running"] .rs-recent-title{color:var(--rs-running)}',
          '@supports ((-webkit-background-clip:text) or (background-clip:text)){[' + STATE_ATTR + '="running"] [class*="_title"],.rs-recent-row[' + STATE_ATTR + '="running"] .rs-recent-title{color:transparent;-webkit-text-fill-color:transparent;background-image:linear-gradient(105deg,transparent 0%,transparent 33.3%,var(--rs-shimmer) 46.7%,var(--rs-shimmer) 53.3%,transparent 66.7%,transparent 100%),linear-gradient(var(--rs-running),var(--rs-running));background-size:300% 100%,100% 100%;background-repeat:no-repeat,no-repeat;-webkit-background-clip:text;background-clip:text,text;animation:rs-running-shimmer 1.5s steps(48,end) .3s infinite}}',
          '@keyframes rs-running-shimmer{0%{background-position:100% 0,0 0}66.6667%,100%{background-position:0% 0,0 0}}',
          '@media (prefers-reduced-motion:reduce){[' + STATE_ATTR + '="running"] [class*="_title"],.rs-recent-row[' + STATE_ATTR + '="running"] .rs-recent-title{background-image:none;color:var(--rs-running);-webkit-text-fill-color:currentColor;animation:none}}',
          '[' + STATE_ATTR + '="unread"] [class*="_title"],.rs-recent-row[' + STATE_ATTR + '="unread"] .rs-recent-title{color:var(--dsw-alias-state-success-primary,#3fae6b)}',
          '[' + STATE_ATTR + '="waiting"] [class*="_title"],.rs-recent-row[' + STATE_ATTR + '="waiting"] .rs-recent-title{color:var(--dsw-alias-state-warn-label,#d99a2b)}',
          /* Virtual "Recent" group: plugin-owned markup that imitates one host group. */
          ".rs-recent{order:-1;flex:0 0 auto;display:flex;flex-direction:column;padding:2px 0 6px;margin:0 0 4px;border-bottom:.5px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1))}",
          ".rs-recent-head{display:flex;align-items:center;gap:6px;width:100%;box-sizing:border-box;height:28px;margin:0;padding:0 10px 0 8px;border:none;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#cfd3d8);font:inherit;font-size:12px;line-height:1.2;text-align:left;cursor:pointer}",
          ".rs-recent-head:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06))}",
          ".rs-recent-head:focus-visible{outline:2px solid var(--dsw-alias-border-l3,rgba(255,255,255,.24));outline-offset:-2px}",
          ".rs-recent-chevron{flex:none;width:12px;height:12px;color:var(--dsw-alias-label-tertiary,#8a8f98);transform:rotate(90deg);transition:transform .12s}",
          '.rs-recent[data-collapsed="true"] .rs-recent-chevron{transform:rotate(0)}',
          ".rs-recent-label{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}",
          /* Aggregate status of the listed sessions, using the host's own dot and
             spinner visuals: spinner while any is running, a dot for attention. */
          ".rs-recent-status{flex:none;display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;color:var(--dsw-alias-label-tertiary,#8a8f98)}",
          '.rs-recent-status[data-kind=""]{display:none}',
          ".rs-dot{position:relative;display:inline-block;flex:none;width:10px;height:10px}",
          '.rs-dot::after{content:"";position:absolute;inset:20%;border-radius:50%;background:currentColor}',
          '.rs-dot[data-state="done"]{color:var(--dsw-alias-state-success-primary)}',
          '.rs-dot[data-state="warning"]{color:var(--dsw-alias-state-warn-primary)}',
          ".rs-dot-spinner{flex:none;color:var(--dsw-alias-label-tertiary)}",
          ".rs-dot-spinner-motion{transform-origin:center;animation:rs-state-dot-spin 1.5s linear infinite}",
          ".rs-dot-spinner-track,.rs-dot-spinner-arc{fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round}",
          ".rs-dot-spinner-track{opacity:.25}",
          ".rs-dot-spinner-arc{stroke-dasharray:12 150;animation:rs-state-dot-dash 1.5s ease-in-out infinite}",
          "@keyframes rs-state-dot-spin{to{transform:rotate(360deg)}}",
          "@keyframes rs-state-dot-dash{0%{stroke-dasharray:12 150;stroke-dashoffset:0}50%{stroke-dasharray:24 150;stroke-dashoffset:-6}100%{stroke-dasharray:12 150;stroke-dashoffset:0}}",
          "@media (prefers-reduced-motion:reduce){.rs-dot-spinner-motion,.rs-dot-spinner-arc{animation:none}.rs-dot-spinner-arc{stroke-dasharray:18 150;stroke-dashoffset:-3}}",
          ".rs-recent-list{display:flex;flex-direction:column}",
          '.rs-recent[data-collapsed="true"] .rs-recent-list{display:none}',
          /* Recent rows copy the host session row: same 32px height, padding,
             title/age type, hover fill and current-session fill. The 16px leading
             cell is kept as an empty spacer so titles align with the main list. */
          ".rs-recent-row{display:flex;align-items:center;gap:0;width:100%;box-sizing:border-box;height:32px;margin:0;padding:0 8px;padding-inline-start:calc(var(--dsh-sidebar-row-padding,12px) - var(--dsh-sidebar-paint-inset,0px));border:none;border-radius:var(--dsw-radius-md,8px);background:transparent;color:var(--dsw-alias-label-primary,#e8e8e8);font:inherit;text-align:left;cursor:pointer}",
          '.rs-recent-row::before{content:"";flex:none;width:16px;height:20px}',
          "@media (hover:hover){.rs-recent-row:hover{background-color:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06))}.rs-recent-row:hover .rs-recent-time{display:none}}",
          '.rs-recent-row[data-current="true"]{background-color:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06))}',
          ".rs-recent-row:focus-visible{outline:2px solid var(--dsw-alias-border-l3,rgba(255,255,255,.24));outline-offset:-2px}",
          ".rs-recent-title{flex:1;min-width:0;margin:0 6px 0 var(--dsh-sidebar-label-gap,6px);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px;line-height:20px;color:inherit}",
          ".rs-recent-time{flex:none;font-size:10px;line-height:16px;color:var(--dsw-alias-label-tertiary,#8a8f98);margin-inline-end:-1px;font-variant-numeric:tabular-nums}",
        ].join("");

        var disposed = false;
        var observer = null;
        var cssTag = null;
        var runtime = {
          ctx: null,
          translate: null,
          sessions: null,
          workspaces: null,
          statuses: null,
          ranks: null,
          ranksSessions: null,
          ranksWorkspaces: null,
          recentNode: null,
          recentSignature: "",
          recentCollapsed: false,
        };
        runtime.recentCollapsed = readCollapsed();

        /* --------------------------- DOM helpers --------------------------- */

        function installCss() {
          if (typeof document === "undefined") return;
          try {
            if (document.querySelector('style[data-plugin-css="' + CSS_ID + '"]') !== null) return;
          } catch (error) { return; }
          var tag = document.createElement("style");
          tag.dataset.plugin = "dsh-recent-sessions";
          tag.dataset.pluginCss = CSS_ID;
          tag.textContent = CSS;
          document.head.appendChild(tag);
          cssTag = tag;
        }

        function sectionOf(header) {
          var current = header.parentElement;
          while (current !== null && current !== undefined) {
            var className = typeof current.className === "string" ? current.className : "";
            if (className.indexOf(SECTION_TOKEN) !== -1) return current;
            current = current.parentElement;
          }
          return null;
        }

        /** Every rendered workspace group: its header, its section and its id. */
        function collect() {
          var out = [];
          if (typeof document === "undefined") return out;
          var headers = document.querySelectorAll('[data-row-key^="' + HEADER_PREFIX + '"]');
          for (var i = 0; i < headers.length; i += 1) {
            var header = headers[i];
            var section = sectionOf(header);
            if (section === null) continue;
            var key = header.getAttribute("data-row-key") || "";
            out.push({ header: header, section: section, key: key, id: key.slice(HEADER_PREFIX.length) });
          }
          return out;
        }

        function sessionIdOf(row) {
          if (row === null || row === undefined || typeof row.getAttribute !== "function") return null;
          var key = row.getAttribute("data-row-key");
          if (typeof key !== "string" || key.indexOf(SESSION_PREFIX) !== 0) {
            if (typeof row.querySelector === "function") {
              var inner = row.querySelector('[data-row-key^="' + SESSION_PREFIX + '"]');
              if (inner !== null) key = inner.getAttribute("data-row-key");
            }
          }
          return typeof key === "string" && key.indexOf(SESSION_PREFIX) === 0 ? key.slice(SESSION_PREFIX.length) : null;
        }

        function setRowState(row, state) {
          if (row === null || row === undefined || typeof row.getAttribute !== "function") return;
          if (state === null || state === undefined) {
            if (row.getAttribute(STATE_ATTR) !== null) row.removeAttribute(STATE_ATTR);
            return;
          }
          if (row.getAttribute(STATE_ATTR) !== state) row.setAttribute(STATE_ATTR, state);
        }

        /* ------------------------ recency ordering ------------------------- */

        function ready(snapshot) {
          if (snapshot === null || snapshot === undefined) return false;
          return snapshot.phase === undefined || snapshot.phase === "ready";
        }

        function statusOf(statuses, id) {
          if (statuses === null || statuses === undefined) return null;
          if (typeof statuses.get === "function") return statuses.get(id) || null;
          return statuses[id] || null;
        }

        /**
         * workspaceId -> freshest `updatedAt` of its own sessions.
         *
         * An empty workspace keeps its place by creation time instead of sinking
         * below every project that merely has an old session. `subtree` is true
         * only when the sidebar actually nests child groups under a parent
         * (workspace-tree grouping): there a child group cannot leave its parent,
         * so the parent ranks by the freshest session of its whole subtree.
         */
        function latestByWorkspace(sessions, workspaces, subtree) {
          var map = new Map();
          if (sessions === null || sessions === undefined || workspaces === null || workspaces === undefined) return map;
          var byId = sessions.byId || {};
          var items = workspaces.items || [];
          var archived = new Set(workspaces.archivedSessionIds || []);
          var created = new Map();
          for (var i = 0; i < items.length; i += 1) {
            var workspace = items[i];
            var ids = workspace.sessionIds || [];
            var latest = 0;
            for (var j = 0; j < ids.length; j += 1) {
              var session = byId[ids[j]];
              if (session === undefined || session === null) continue;
              if (session.blank === true) continue;
              if (session.origin === "subagent") continue;
              if (archived.has(session.id)) continue;
              var updated = typeof session.updatedAt === "number" ? session.updatedAt : 0;
              if (updated > latest) latest = updated;
            }
            map.set(workspace.workspaceId, latest);
            created.set(workspace.workspaceId, workspace.createdAt);
          }
          map.forEach(function (value, id) {
            if (value !== 0) return;
            var at = created.get(id);
            var parsed = typeof at === "number" ? at : (typeof at === "string" ? Date.parse(at) : NaN);
            if (Number.isFinite(parsed) && parsed > 0) map.set(id, parsed);
          });
          if (subtree !== true) return map;
          var paths = [];
          for (var p = 0; p < items.length; p += 1) {
            var row = items[p];
            if (typeof row.path !== "string" || row.path === "") continue;
            var normalized = row.path.replace(/[\\/]+$/, "").toLowerCase();
            paths.push({ id: row.workspaceId, path: normalized, depth: normalized.split(/[\\/]+/).length });
          }
          /* Deepest first: a parent then sees the already-boosted child value,
             so a chain of three or more levels does not depend on item order. */
          paths.sort(function (a, b) { return b.depth - a.depth; });
          for (var a = 0; a < paths.length; a += 1) {
            var parent = paths[a];
            var own = map.get(parent.id) || 0;
            var best = own;
            for (var b = 0; b < paths.length; b += 1) {
              var child = paths[b];
              if (child.id === parent.id || child.path.length <= parent.path.length) continue;
              if (child.path.indexOf(parent.path + "\\") !== 0 && child.path.indexOf(parent.path + "/") !== 0) continue;
              var childValue = map.get(child.id) || 0;
              if (childValue > best) best = childValue;
            }
            if (best !== own) map.set(parent.id, best);
          }
          return map;
        }

        function busyRankOf(section) {
          var raw = section.getAttribute(BUSY_RANK_ATTR);
          if (raw === null || raw === "") return 0;
          var value = Number(raw);
          return Number.isFinite(value) ? value : 0;
        }

        /**
         * Write flex `order` on every sibling group.
         *
         * Returns the number of DOM writes, which is what the tests assert: a
         * repeated pass over unchanged data must write nothing.
         */
        function orderGroups(entries, latest) {
          var byParent = new Map();
          for (var i = 0; i < entries.length; i += 1) {
            var parent = entries[i].section.parentElement;
            if (parent === null || parent === undefined) continue;
            var list = byParent.get(parent);
            if (list === undefined) {
              list = [];
              byParent.set(parent, list);
            }
            list.push(entries[i]);
          }
          var writes = 0;
          byParent.forEach(function (list, parent) {
            if (list.length < 2) return;
            if (parent.getAttribute(ROOT_ATTR) !== "true") {
              parent.setAttribute(ROOT_ATTR, "true");
              writes += 1;
            }
            list.sort(function (a, b) {
              var ua = a.id === "" ? 1 : 0;
              var ub = b.id === "" ? 1 : 0;
              if (ua !== ub) return ua - ub;
              var ra = busyRankOf(a.section);
              var rb = busyRankOf(b.section);
              if (ra !== rb) return rb - ra;
              var la = a.id === "" ? -1 : (latest.get(a.id) || 0);
              var lb = b.id === "" ? -1 : (latest.get(b.id) || 0);
              return lb - la;
            });
            for (var k = 0; k < list.length; k += 1) {
              var section = list[k].section;
              var value = String(k);
              if (section.style.order !== value) {
                section.style.order = value;
                writes += 1;
              }
              if (section.getAttribute(RANK_ATTR) !== value) section.setAttribute(RANK_ATTR, value);
            }
          });
          return writes;
        }

        /* ---------------------------- colours ------------------------------ */

        /**
         * running / unread / waiting per session id.
         *
         * Waiting on the user outranks everything; running outranks unread.
         */
        function statesOf(sessions, statuses) {
          var byId = (sessions !== null && sessions !== undefined && sessions.byId) || {};
          var states = {};
          for (var id in byId) {
            if (!Object.prototype.hasOwnProperty.call(byId, id)) continue;
            var session = byId[id];
            if (session === null || session === undefined) continue;
            if (session.blank === true || session.origin === "subagent") continue;
            var status = statusOf(statuses, id);
            var running = status !== null ? status.running === true : session.running === true;
            var unread = status !== null ? status.completionUnread === true : session.completed === true;
            var pending = status !== null && status.pendingInteraction !== null && status.pendingInteraction !== undefined
              ? status.pendingInteraction.kind
              : undefined;
            var waiting = pending === "approval" || pending === "plan-review" || pending === "question";
            states[id] = waiting ? "waiting" : running ? "running" : unread ? "unread" : null;
          }
          return states;
        }

        /* ----------------------------- passes ------------------------------ */

        function liveEntries() {
          return collect();
        }

        /** True when at least one rendered group sits inside another group's section. */
        function sidebarIsTree(entries) {
          for (var i = 0; i < entries.length; i += 1) {
            var node = entries[i].section.parentElement;
            while (node !== null && node !== undefined) {
              var className = typeof node.className === "string" ? node.className : "";
              if (className.indexOf(SECTION_TOKEN) !== -1) return true;
              node = node.parentElement;
            }
          }
          return false;
        }

        /** Recompute the ranking only when a store snapshot or the layout mode changed. */
        function ranksNow(subtree) {
          var sessions = runtime.sessions;
          var workspaces = runtime.workspaces;
          if (!ready(sessions) || !ready(workspaces)) return null;
          if (runtime.ranks === null || runtime.ranksSessions !== sessions || runtime.ranksWorkspaces !== workspaces
            || runtime.ranksSubtree !== subtree) {
            runtime.ranks = latestByWorkspace(sessions, workspaces, subtree);
            runtime.ranksSessions = sessions;
            runtime.ranksWorkspaces = workspaces;
            runtime.ranksSubtree = subtree;
          }
          return runtime.ranks;
        }

        /**
         * Whether the workspace view is in manual order.
         *
         * The host persists its view store as plain JSON in localStorage
         * (`dsh.workspace.view.v5` today): `orderBy: 'updated' | 'manual'`.
         * Recency sorting is wanted only for 'updated'; a missing or unreadable
         * entry keeps the DSH default ('updated').
         */
        function viewOrderIsManual() {
          try {
            var storage = window.localStorage;
            if (storage === null || storage === undefined) return false;
            var keys = [];
            if (typeof storage.length === "number" && typeof storage.key === "function") {
              for (var i = 0; i < storage.length; i += 1) {
                var key = storage.key(i);
                if (typeof key === "string" && key.indexOf(VIEW_STORE_PREFIX) === 0) keys.push(key);
              }
            }
            if (keys.length === 0) keys.push(VIEW_STORE_PREFIX + "v5");
            /* Highest version first: a newer host moves the store to another key
               and may leave the previous one behind. */
            keys.sort(function (a, b) {
              var va = Number(String(a).slice(VIEW_STORE_PREFIX.length).replace(/^v/, ""));
              var vb = Number(String(b).slice(VIEW_STORE_PREFIX.length).replace(/^v/, ""));
              if (Number.isFinite(va) && Number.isFinite(vb) && va !== vb) return vb - va;
              return String(b).localeCompare(String(a));
            });
            for (var k = 0; k < keys.length; k += 1) {
              var raw = null;
              try { raw = storage.getItem(keys[k]); } catch (error) { raw = null; }
              if (typeof raw !== "string" || raw === "") continue;
              var state = null;
              try { state = JSON.parse(raw); } catch (error) { state = null; }
              if (state !== null && state !== undefined
                && (state.orderBy === "manual" || state.orderBy === "updated")) {
                return state.orderBy === "manual";
              }
            }
            return false;
          } catch (error) {
            return false;
          }
        }

        /**
         * Drop the ordering this plugin wrote: section flex order, its rank marker
         * and the forced flex container. Runs when the view switches to manual, so
         * the host's own order is visible again. Idempotent.
         */
        function clearOrder(entries) {
          var writes = 0;
          var parents = new Set();
          for (var i = 0; i < entries.length; i += 1) {
            var section = entries[i].section;
            if (section.style !== undefined && section.style !== null && section.style.order !== "") {
              if (typeof section.style.removeProperty === "function") section.style.removeProperty("order");
              else section.style.order = "";
              writes += 1;
            }
            if (section.getAttribute(RANK_ATTR) !== null) section.removeAttribute(RANK_ATTR);
            var parent = section.parentElement;
            if (parent !== null && parent !== undefined) parents.add(parent);
          }
          parents.forEach(function (parent) {
            if (parent.getAttribute(ROOT_ATTR) === "true") {
              parent.removeAttribute(ROOT_ATTR);
              writes += 1;
            }
          });
          return writes;
        }

        /** Synchronous sort pass. Never called from a status subscription. */
        function sortNow() {
          if (disposed) return 0;
          var entries = liveEntries();
          var writes = 0;
          if (entries.length > 0) {
            if (viewOrderIsManual()) {
              writes = clearOrder(entries);
            } else {
              var ranks = ranksNow(sidebarIsTree(entries));
              if (ranks !== null) writes = orderGroups(entries, ranks);
            }
          }
          /* The virtual group follows the same pass: present exactly where groups are. */
          recentNow();
          return writes;
        }

        /** Every rendered Session row, inside a group section or in the flat list. */
        function paintedRows() {
          var out = [];
          if (typeof document === "undefined") return out;
          var rows = document.querySelectorAll('[data-row-key^="' + SESSION_PREFIX + '"]');
          for (var i = 0; i < rows.length; i += 1) out.push(rows[i]);
          return out;
        }

        /** Synchronous colour pass; writes an attribute only when it changed. */
        function paintNow() {
          if (disposed) return 0;
          if (!ready(runtime.sessions)) return 0;
          var states = statesOf(runtime.sessions, runtime.statuses);
          var rows = paintedRows();
          var writes = 0;
          for (var i = 0; i < rows.length; i += 1) {
            var row = rows[i];
            var id = sessionIdOf(row);
            var wanted = id === null ? null : (states[id] || null);
            if (row.getAttribute(STATE_ATTR) !== wanted) {
              setRowState(row, wanted);
              writes += 1;
            }
          }
          paintRecentRows();
          return writes;
        }

        /* --------------------------- recent group -------------------------- */

        /** Page-language dictionary, used only when the host locale is unavailable. */
        function fallbackPageWords() {
          var language = "";
          try {
            if (typeof document !== "undefined" && document.documentElement !== null && document.documentElement !== undefined) {
              language = String(document.documentElement.lang || "");
            }
          } catch (error) { language = ""; }
          return language.toLowerCase().indexOf("ru") === 0 ? RU : EN;
        }

        /**
         * "Recent" copy through the host locale namespace.
         *
         * The bound translator follows the active DSH language, so the group title
         * and its ages switch with the application language instead of being fixed
         * to the page's documentElement lang.
         */
        function translate(key) {
          if (runtime.translate !== null && runtime.translate !== undefined) {
            try {
              var value = runtime.translate(key);
              if (typeof value === "string" && value !== "" && value !== key) return value;
            } catch (error) { /* fall through to the page language */ }
          }
          var dictionary = fallbackPageWords();
          return dictionary[key] || EN[key] || key;
        }

        function readCollapsed() {
          try { return window.localStorage.getItem(RECENT_COLLAPSED_KEY) === "1"; } catch (error) { return false; }
        }

        function writeCollapsed(value) {
          try { window.localStorage.setItem(RECENT_COLLAPSED_KEY, value ? "1" : "0"); } catch (error) { /* memory only */ }
        }

        function sessionTitle(session, id) {
          var title = session !== null && session !== undefined && typeof session.title === "string" ? session.title.trim() : "";
          if (title !== "") return title;
          var fallback = typeof id === "string" ? id : "";
          return fallback.length > 12 ? fallback.slice(0, 12) : fallback;
        }

        /**
         * The freshest ordinary sessions across every workspace, newest first.
         *
         * Archive, the blank draft and subagent sessions are excluded, exactly
         * like the host list. The rows also stay inside their own groups: this is
         * a view, not a move.
         */
        function recentSessions(sessions, workspaces, limit) {
          var out = [];
          if (sessions === null || sessions === undefined) return out;
          var byId = sessions.byId || {};
          var archived = new Set((workspaces !== null && workspaces !== undefined && workspaces.archivedSessionIds) || []);
          for (var id in byId) {
            if (!Object.prototype.hasOwnProperty.call(byId, id)) continue;
            var session = byId[id];
            if (session === null || session === undefined) continue;
            if (session.blank === true || session.origin === "subagent") continue;
            if (archived.has(id)) continue;
            var updated = typeof session.updatedAt === "number" ? session.updatedAt : 0;
            if (updated <= 0) continue;
            out.push({ id: id, title: sessionTitle(session, id), updatedAt: updated });
          }
          out.sort(function (a, b) {
            if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
            return a.id < b.id ? -1 : 1;
          });
          var max = typeof limit === "number" && limit > 0 ? limit : RECENT_LIMIT;
          return out.slice(0, max);
        }

        /** Compact age, localized through the same host namespace as the title. */
        function timeText(updatedAt, now) {
          if (typeof updatedAt !== "number" || !Number.isFinite(updatedAt) || updatedAt <= 0) return "";
          var reference = typeof now === "number" ? now : Date.now();
          var delta = Math.max(0, reference - updatedAt);
          if (delta < 60000) return translate("recent.now");
          var minutes = Math.floor(delta / 60000);
          if (minutes < 60) return minutes + translate("recent.minute");
          var hours = Math.floor(minutes / 60);
          if (hours < 24) return hours + translate("recent.hour");
          var days = Math.floor(hours / 24);
          if (days < 7) return days + translate("recent.day");
          try {
            var language = typeof document !== "undefined" && document.documentElement !== null ? document.documentElement.lang : "";
            return new Date(updatedAt).toLocaleDateString(language || undefined);
          } catch (error) {
            return days + translate("recent.day");
          }
        }

        function openSession(sessionId) {
          var service = null;
          try {
            service = runtime.ctx !== null && runtime.ctx !== undefined && typeof runtime.ctx.get === "function"
              ? runtime.ctx.get("uiWorkspace")
              : null;
          } catch (error) { service = null; }
          if (service !== null && service !== undefined && typeof service.openSession === "function") {
            try { service.openSession(sessionId); return; } catch (error) { /* fall back to the host row */ }
          }
          var row = null;
          try { row = document.querySelector('[data-row-key="session:' + sessionId + '"]'); } catch (error) { row = null; }
          if (row !== null && typeof row.click === "function") {
            try { row.click(); } catch (error) { /* nothing else to try */ }
          }
        }

        /** The container every top-level workspace group lives in, or null. */
        function topLevelContainer(entries) {
          for (var i = 0; i < entries.length; i += 1) {
            var node = entries[i].section.parentElement;
            var nested = false;
            while (node !== null && node !== undefined) {
              var className = typeof node.className === "string" ? node.className : "";
              if (className.indexOf(SECTION_TOKEN) !== -1) { nested = true; break; }
              node = node.parentElement;
            }
            if (!nested) return entries[i].section.parentElement;
          }
          return null;
        }

        function recentRow(item, now) {
          var row = document.createElement("button");
          row.type = "button";
          row.className = "rs-recent-row";
          row.setAttribute("data-rs-recent-row", item.id);
          row.setAttribute("title", item.title);
          var title = document.createElement("span");
          title.className = "rs-recent-title";
          title.textContent = item.title;
          var time = document.createElement("span");
          time.className = "rs-recent-time";
          time.textContent = timeText(item.updatedAt, now);
          row.appendChild(title);
          row.appendChild(time);
          row.addEventListener("click", function () { openSession(item.id); });
          return row;
        }

        function existingRecentNodes() {
          var out = [];
          if (typeof document === "undefined") return out;
          try {
            var found = document.querySelectorAll('[data-rs-recent="true"]');
            for (var i = 0; i < found.length; i += 1) out.push(found[i]);
          } catch (error) { /* nothing to deduplicate */ }
          return out;
        }

        function createRecentRoot() {
          var root = document.createElement("div");
          root.className = "rs-recent";
          root.setAttribute("data-rs-recent", "true");
          root.setAttribute(OWNER_ATTR, OWNER_TOKEN);
          root.setAttribute("role", "group");
          return root;
        }

        /** Rebuild the header and rows inside one stable root element. */
        function fillRecent(root, items) {
          while (root.firstChild !== null && root.firstChild !== undefined) root.removeChild(root.firstChild);
          root.setAttribute("aria-label", translate("recent.aria"));
          if (runtime.recentCollapsed) root.setAttribute("data-collapsed", "true");
          else root.removeAttribute("data-collapsed");

          var head = document.createElement("button");
          head.type = "button";
          head.className = "rs-recent-head";
          head.setAttribute("aria-expanded", runtime.recentCollapsed ? "false" : "true");
          head.innerHTML = '<svg class="rs-recent-chevron" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M4.2 2.6 7.8 6l-3.6 3.4" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
          var label = document.createElement("span");
          label.className = "rs-recent-label";
          label.textContent = translate("recent.title");
          head.appendChild(label);
          var status = document.createElement("span");
          status.className = "rs-recent-status";
          status.setAttribute("data-rs-recent-status", "true");
          status.setAttribute("data-kind", "");
          status.setAttribute("aria-hidden", "true");
          head.appendChild(status);
          head.addEventListener("click", function (event) {
            if (event !== undefined && typeof event.stopPropagation === "function") event.stopPropagation();
            runtime.recentCollapsed = !runtime.recentCollapsed;
            writeCollapsed(runtime.recentCollapsed);
            runtime.recentSignature = "";
            recentNow();
          });
          root.appendChild(head);

          var list = document.createElement("div");
          list.className = "rs-recent-list";
          var now = Date.now();
          for (var i = 0; i < items.length; i += 1) list.appendChild(recentRow(items[i], now));
          root.appendChild(list);
        }

        /** Drop every copy of the section, including orphans from an earlier HMR generation. */
        function removeRecent() {
          runtime.recentNode = null;
          runtime.recentSignature = "";
          var nodes = existingRecentNodes();
          for (var i = 0; i < nodes.length; i += 1) {
            try {
              if (typeof nodes[i].remove === "function") nodes[i].remove();
            } catch (error) { /* already detached */ }
          }
        }

        /** The session the conversation view currently shows, from its DOM hook. */
        function currentSessionId() {
          if (typeof document === "undefined") return null;
          var element = null;
          try { element = document.querySelector("[data-conversation-session]"); } catch (error) { element = null; }
          if (element === null || element === undefined || typeof element.getAttribute !== "function") return null;
          var id = element.getAttribute("data-conversation-session");
          return typeof id === "string" && id !== "" ? id : null;
        }

        /**
         * The aggregate status shown beside the "Recent" title.
         *
         * Same priority as a host session row: waiting for the user first, then a
         * running session, then finished-unread; null instead of the neutral idle
         * dot, which says nothing about a group.
         */
        function recentStatusKind(states, ids) {
          var waiting = false;
          var running = false;
          var unread = false;
          for (var i = 0; i < ids.length; i += 1) {
            var state = states !== null && states !== undefined ? states[ids[i]] : null;
            if (state === "waiting") waiting = true;
            else if (state === "running") running = true;
            else if (state === "unread") unread = true;
          }
          if (waiting) return "warning";
          if (running) return "ongoing";
          if (unread) return "done";
          return null;
        }

        /** Repaint the group's aggregate status in the header slot. */
        function paintRecentStatus(states) {
          var node = runtime.recentNode;
          if (node === null || node === undefined || typeof node.querySelector !== "function") return 0;
          var slot = node.querySelector("[data-rs-recent-status]");
          if (slot === null || slot === undefined) return 0;
          var rows = node.querySelectorAll("[data-rs-recent-row]");
          var ids = [];
          for (var i = 0; i < rows.length; i += 1) {
            var id = rows[i].getAttribute("data-rs-recent-row");
            if (id !== null) ids.push(id);
          }
          var kind = recentStatusKind(states, ids);
          var wanted = kind === null ? "" : kind;
          var label = kind === null ? ""
            : kind === "warning" ? translate("recent.status.waiting")
              : kind === "ongoing" ? translate("recent.status.running")
                : translate("recent.status.unread");
          var current = slot.getAttribute("data-kind") || "";
          if (current === wanted) {
            if (wanted !== "" && slot.getAttribute("aria-label") !== label) {
              slot.setAttribute("aria-label", label);
              slot.setAttribute("title", label);
              return 1;
            }
            return 0;
          }
          slot.setAttribute("data-kind", wanted);
          while (slot.firstChild !== null && slot.firstChild !== undefined) slot.removeChild(slot.firstChild);
          if (wanted === "") {
            slot.setAttribute("aria-hidden", "true");
            slot.removeAttribute("role");
            slot.removeAttribute("aria-label");
            slot.removeAttribute("title");
            return 1;
          }
          slot.removeAttribute("aria-hidden");
          slot.setAttribute("role", "img");
          slot.setAttribute("aria-label", label);
          slot.setAttribute("title", label);
          if (wanted === "ongoing") {
            /* Same geometry and motion as the host's StateDot spinner. */
            slot.innerHTML = '<svg class="rs-dot-spinner" data-state="ongoing" width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><g class="rs-dot-spinner-motion"><circle class="rs-dot-spinner-track" cx="12" cy="12" r="9.5"/><circle class="rs-dot-spinner-arc" cx="12" cy="12" r="9.5"/></g></svg>';
          } else {
            slot.innerHTML = '<span class="rs-dot" data-state="' + wanted + '"></span>';
          }
          return 1;
        }

        /** Repaint state colours, ages and the current-session fill (no rebuild). */
        function paintRecentRows() {
          var node = runtime.recentNode;
          if (node === null || node === undefined || node.isConnected !== true) return 0;
          if (!ready(runtime.sessions)) return 0;
          var states = statesOf(runtime.sessions, runtime.statuses);
          var byId = runtime.sessions.byId || {};
          var current = currentSessionId();
          var now = Date.now();
          var rows = node.querySelectorAll("[data-rs-recent-row]");
          var writes = 0;
          for (var i = 0; i < rows.length; i += 1) {
            var row = rows[i];
            var id = row.getAttribute("data-rs-recent-row");
            var wanted = id === null ? null : (states[id] || null);
            if (row.getAttribute(STATE_ATTR) !== wanted) {
              setRowState(row, wanted);
              writes += 1;
            }
            var isCurrent = id !== null && current !== null && id === current;
            if ((row.getAttribute("data-current") === "true") !== isCurrent) {
              if (isCurrent) {
                row.setAttribute("data-current", "true");
                row.setAttribute("aria-current", "true");
              } else {
                row.removeAttribute("data-current");
                row.removeAttribute("aria-current");
              }
              writes += 1;
            }
            var session = id === null ? null : byId[id];
            if (session === null || session === undefined) continue;
            var time = typeof row.querySelector === "function" ? row.querySelector(".rs-recent-time") : null;
            if (time !== null) {
              var text = timeText(session.updatedAt, now);
              if (time.textContent !== text) time.textContent = text;
            }
          }
          writes += paintRecentStatus(states);
          return writes;
        }

        /**
         * Keep the virtual "Recent" group above the top-level workspace groups.
         *
         * It exists only where groups exist (workspace and tree grouping); the flat
         * list and the search view have no group sections, so it is removed there.
         * Rebuilt only when the selected sessions, their titles or the collapsed
         * state change - a session simply updating its `updatedAt` repaints the age
         * label in place.
         */
        function recentNow() {
          if (disposed) return 0;
          var entries = liveEntries();
          if (entries.length === 0) { removeRecent(); return 0; }
          var container = topLevelContainer(entries);
          if (container === null) { removeRecent(); return 0; }
          if (!ready(runtime.sessions) || !ready(runtime.workspaces)) { removeRecent(); return 0; }

          var items = recentSessions(runtime.sessions, runtime.workspaces, RECENT_LIMIT);
          var signature = items.map(function (item) {
            return item.id + "\u0001" + item.title;
          }).join("\u0002") + "\u0003" + (runtime.recentCollapsed ? "1" : "0")
            + "\u0004" + translate("recent.title") + "\u0001" + translate("recent.aria");

          /* Keep exactly one section in the container: adopt this generation's own
             node when it survived, drop every other copy (including sections left
             behind by a hot reload), then rebuild only when the data changed. */
          var nodes = existingRecentNodes();
          var ours = [];
          for (var n = 0; n < nodes.length; n += 1) {
            if (nodes[n].getAttribute(OWNER_ATTR) === OWNER_TOKEN) {
              ours.push(nodes[n]);
              continue;
            }
            try { nodes[n].remove(); } catch (error) { /* already detached */ }
          }

          var node = runtime.recentNode;
          if (node !== null && ours.indexOf(node) === -1) node = null;
          if (node === null && ours.length > 0) node = ours[0];
          for (var o = 0; o < ours.length; o += 1) {
            if (ours[o] === node) continue;
            try { ours[o].remove(); } catch (error) { /* already detached */ }
          }
          if (node !== null && (node.isConnected !== true || node.parentElement !== container)) {
            try { node.remove(); } catch (error) { /* already detached */ }
            node = null;
          }
          if (node === null) {
            node = createRecentRoot();
            container.insertBefore(node, container.firstElementChild);
          }
          runtime.recentNode = node;
          if (container.firstElementChild !== node) container.insertBefore(node, container.firstElementChild);

          if (signature === runtime.recentSignature && typeof node.querySelector === "function"
            && node.querySelector("[data-rs-recent-row]") !== null) {
            paintRecentRows();
            return 0;
          }
          fillRecent(node, items);
          runtime.recentSignature = signature;
          paintRecentRows();
          return 1;
        }

        function unpaint() {
          if (typeof document === "undefined") return;
          try {
            var painted = document.querySelectorAll("[" + RANK_ATTR + "],[" + STATE_ATTR + "],[" + ROOT_ATTR + "]");
            for (var i = 0; i < painted.length; i += 1) {
              var element = painted[i];
              element.removeAttribute(RANK_ATTR);
              element.removeAttribute(STATE_ATTR);
              element.removeAttribute(ROOT_ATTR);
              if (element.style !== undefined && element.style !== null && typeof element.style.removeProperty === "function") {
                element.style.removeProperty("order");
              }
            }
          } catch (error) { /* a half-painted list is not worth a crash */ }
          if (cssTag !== null && typeof cssTag.remove === "function") {
            try { cssTag.remove(); } catch (error) { /* already gone */ }
            cssTag = null;
          }
        }

        /* --------------------------- DOM observer -------------------------- */

        function elementInSidebar(node) {
          var element = node;
          if (element === null || element === undefined) return false;
          if (element.nodeType !== 1) element = element.parentElement;
          if (element === null || element === undefined || typeof element.closest !== "function") return false;
          try {
            if (element.closest('[class*="' + SECTION_TOKEN + '"]') !== null) return true;
            var key = element.getAttribute("data-row-key");
            return typeof key === "string" && key.indexOf(HEADER_PREFIX) === 0;
          } catch (error) {
            return false;
          }
        }

        function recordsTouchSidebar(records) {
          var list = Array.isArray(records) ? records : [];
          for (var i = 0; i < list.length; i += 1) {
            var record = list[i];
            if (record === null || record === undefined) continue;
            if (elementInSidebar(record.target)) return true;
            var added = record.addedNodes || [];
            for (var j = 0; j < added.length; j += 1) {
              if (elementInSidebar(added[j])) return true;
            }
            /* A view switch removes the group sections instead of adding some:
               that is also the signal to drop or restore the recent group. */
            var removed = record.removedNodes || [];
            for (var k = 0; k < removed.length; k += 1) {
              if (elementInSidebar(removed[k])) return true;
            }
          }
          return false;
        }

        /** Whether the batch carries the conversation's current-session hook. */
        function conversationChanged(records) {
          var list = Array.isArray(records) ? records : [];
          for (var i = 0; i < list.length; i += 1) {
            var record = list[i];
            if (record !== null && record !== undefined && record.type === "attributes"
              && record.attributeName === "data-conversation-session") return true;
          }
          return false;
        }

        function installObserver() {
          if (typeof MutationObserver !== "function" || typeof document === "undefined") return;
          if (document.body === null || document.body === undefined) {
            /* The Client half may apply before the frame exists; observe once it does. */
            if (typeof document.addEventListener === "function") {
              document.addEventListener("DOMContentLoaded", function () {
                if (!disposed && observer === null) installObserver();
              }, { once: true });
            }
            return;
          }
          observer = new MutationObserver(function (records) {
            if (disposed) return;
            /* A host re-render can drop our injected section while leaving the
               groups intact; that removal is worth one pass as well. */
            var detached = runtime.recentNode !== null && runtime.recentNode.isConnected !== true;
            if (!detached && !recordsTouchSidebar(records)) {
              /* Switching the open session only moves the current-row fill. */
              if (conversationChanged(records)) paintNow();
              return;
            }
            /* Microtask, therefore still before the next paint: the host may have
               re-created the groups, and the cached order goes back immediately. */
            try {
              sortNow();
              paintNow();
            } catch (error) {
              console.warn("[dsh-recent-sessions] pass failed:", error);
            }
          });
          observer.observe(document.body, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ["data-row-key", "data-conversation-session"],
          });
        }

        function removeObserver() {
          if (observer !== null && typeof observer.disconnect === "function") observer.disconnect();
          observer = null;
        }

        /* --------------------------- components ---------------------------- */

        /**
         * The sidebar pass.
         *
         * Two effects: the first subscribes to RECENCY data only (sessions and
         * workspaces), the second to the status feed. Splitting them is the
         * whole fix - a status update re-renders this component but the
         * ordering effect does not run for it.
         */
        function SidebarEffects(props) {
          var sessions = props.useSessions(function (state) { return state; });
          var workspaces = props.useWorkspaces(function (state) { return state; });
          var statuses = props.useSessionStatus(function (state) { return state; });
          var layout = typeof react.useLayoutEffect === "function" ? react.useLayoutEffect : react.useEffect;

          layout(function () {
            runtime.sessions = sessions;
            runtime.workspaces = workspaces;
            sortNow();
          }, [sessions, workspaces]);

          layout(function () {
            runtime.statuses = statuses;
            paintNow();
          }, [statuses, sessions]);

          return null;
        }

        /* ------------------------------ plugin ----------------------------- */

        var inject = ["slots", "locale"];

        function apply(ctx) {
          /* A re-applied module (HMR, or an enable after disable) starts clean. */
          disposed = false;
          runtime.ctx = ctx;
          runtime.translate = null;
          try {
            if (ctx.locale !== null && ctx.locale !== undefined && typeof ctx.locale.bind === "function") {
              runtime.translate = ctx.locale.bind(NS);
            }
          } catch (error) { runtime.translate = null; }
          installCss();

          ctx.effect(function () {
            /* Single-locale registrations: the typed two-argument form insists on
               both baseline dictionaries, and this namespace is outside the merge
               table. English is also the fallback for every other language. */
            var disposers = [];
            var add = function (locale, dict) {
              try {
                var dispose = ctx.locale.register(NS, locale, dict);
                if (typeof dispose === "function") disposers.push(dispose);
              } catch (error) { /* the page-language fallback still works */ }
            };
            add("en", EN);
            add("ru", RU);
            return function () {
              for (var i = 0; i < disposers.length; i += 1) {
                try { disposers[i](); } catch (error) { /* already gone */ }
              }
            };
          }, "dsh-recent-sessions: dictionaries");

          ctx.effect(function () {
            /* A language switch must relabel the section immediately. */
            var unsubscribe = null;
            try {
              if (typeof ctx.locale.subscribe === "function") {
                unsubscribe = ctx.locale.subscribe(function () {
                  if (disposed) return;
                  runtime.recentSignature = "";
                  recentNow();
                });
              }
            } catch (error) { unsubscribe = null; }
            return function () {
              if (typeof unsubscribe === "function") {
                try { unsubscribe(); } catch (error) { /* already gone */ }
              }
            };
          }, "dsh-recent-sessions: locale listener");

          ctx.effect(function () {
            installObserver();
            return function () { removeObserver(); };
          }, "dsh-recent-sessions: sidebar observer");

          ctx.effect(function () {
            return function () {
              disposed = true;
              removeObserver();
              removeRecent();
              unpaint();
            };
          }, "dsh-recent-sessions: teardown");

          ctx.slots.inject("shell.overlay", function () {
            return ctx.slots.register({
              name: "shell.overlay",
              id: "recent-sessions",
              order: 5,
            }, SidebarEffects);
          });
        }

        /* Test hooks: pure functions, no DOM required except orderGroups. */
        exports.__test = {
          latestByWorkspace: latestByWorkspace,
          orderGroups: orderGroups,
          clearOrder: clearOrder,
          viewOrderIsManual: viewOrderIsManual,
          statesOf: statesOf,
          recentStatusKind: recentStatusKind,
          recentSessions: recentSessions,
          timeText: timeText,
          sectionOf: sectionOf,
          sessionIdOf: sessionIdOf,
          ready: ready,
        };

        exports.name = "dsh-recent-sessions";
        exports.inject = inject;
        exports.apply = apply;
        return module.exports;
      },
    });
  } catch (error) {
    console.warn("[dsh-recent-sessions] client half failed to load:", error);
  }
})();
