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
        /* Host relative-time bucketing keeps the Recent/Pinned ages identical
           to the general session list; the fallback below mirrors it. */
        var primitives = null;
        try {
          primitives = require("@deepseek-ai/dsh-client-ui-primitives/client");
        } catch (error) {
          try { primitives = require("@deepseek-ai/dsh-client-ui-primitives"); } catch (error2) { primitives = null; }
        }

        var HEADER_PREFIX = "workspace:";
        var SESSION_PREFIX = "session:";
        var SECTION_TOKEN = "_groupSection";
        var ROOT_ATTR = "data-rs-root";
        var RANK_ATTR = "data-rs-rank";
        var STATE_ATTR = "data-rs-state";
        var BUSY_RANK_ATTR = "data-busy-rank";
        var CSS_ID = "dsh-recent-sessions/css";
        /* The Recent group starts with this many rows; "show more" adds one batch
           at a time and "collapse" returns to this size. */
        var RECENT_PAGE = 5;
        var PINNED_GROUP_ORDER_BASE = -9000;
        /* Material "push_pin" glyph for the pinned panel and workspace controls. */
        var PIN_PATH = "M16,9V4h1c0.55,0 1-0.45 1-1s-0.45-1-1-1H7C6.45,2 6,2.45 6,3s0.45,1 1,1h1v5c0,1.66-1.34,3-3,3v2h5.97v7l1,1 1-1v-7H19v-2c-1.66,0-3-1.34-3-3z";
        var PIN_SMALL_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="' + PIN_PATH + '"/></svg>';
        var PINNED_COLLAPSED_KEY = "dsh.recent-sessions.pinnedCollapsed.v1";
        var PINNED_ORDER_KEY = "dsh.recent-sessions.pinnedOrder.v1";
        var PINNED_WORKSPACES_KEY = "dsh.recent-sessions.pinnedWorkspaces.v1";
        /* Material "history" glyph, supplied as an SVG and colored via currentColor. */
        var HISTORY_ICON = '<svg class="rs-recent-history" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M12,22q-3.55,0-6.26-2.18T2.25,14.27q-0.1-0.42 0.15-0.76t0.67-0.39t0.75,0.2T4.28,14q0.67,2.63 2.81,4.31T12,20q3.35,0 5.68-2.32T20,12T17.68,6.32T12,4Q9.85,4 8.01,5.06T5.1,8H7Q7.43,8 7.71,8.29T8,9Q8,9.42 7.71,9.71T7,10H3.6Q3.05,10 2.73,9.56T2.58,8.63Q3.63,5.68 6.2,3.84T12,2q2.08,0 3.9,0.79t3.17,2.14q1.35,1.35 2.14,3.17Q22,9.92 22,12t-0.79,3.9t-2.14,3.17q-1.35,1.35-3.17,2.14T12,22Zm1-10.4l2.5,2.5q0.28,0.28 0.28,0.7q0,0.43-0.28,0.7t-0.7,0.28T14.1,15.5l-2.8-2.8q-0.15-0.15-0.22-0.34T11,11.98V8q0-0.43 0.29-0.71T12,7t0.71,0.29T13,8v3.6Z"/></svg>';
        var TRIANGLE_ICON = '<svg class="rs-recent-chevron" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M4 2.5 9 6 4 9.5Z" fill="currentColor"/></svg>';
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
          "recent.minutes": "{n}min",
          "recent.hours": "{n}h",
          "recent.days": "{n}d",
          "recent.months": "{n}mo",
          "recent.years": "{n}y",
          "recent.reveal": "Show in tree",
          "recent.more": "Show more sessions",
          "recent.collapse": "Collapse",
          "pinned.title": "Pinned",
          "pinned.aria": "Pinned sessions",
          "pinned.pinWorkspace": "Pin workspace",
          "pinned.unpinWorkspace": "Unpin workspace",
          "pinned.workspaceIndicator": "Pinned workspace",
          "pinned.blankTitle": "New session",
          "recent.manual.badge": "Manual",
          "recent.manual.hint": "Group sorting is off: the view order is set to Manual",
        };
        var RU = {
          "recent.title": "Недавние",
          "recent.aria": "Недавние сессии",
          "recent.now": "сейчас",
          "recent.minutes": "{n}мин",
          "recent.hours": "{n}h",
          "recent.days": "{n}d",
          "recent.months": "{n}mo",
          "recent.years": "{n}y",
          "recent.reveal": "Показать в дереве",
          "recent.more": "Показать больше сеансов",
          "recent.collapse": "Свернуть",
          "pinned.title": "Закрепленные",
          "pinned.aria": "Закрепленные сессии",
          "pinned.pinWorkspace": "Закрепить пространство",
          "pinned.unpinWorkspace": "Открепить пространство",
          "pinned.workspaceIndicator": "Закрепленное пространство",
          "pinned.blankTitle": "Новая сессия",
          "recent.manual.badge": "Вручную",
          "recent.manual.hint": "Сортировка групп выключена: в настройках вида выбран режим «Вручную»",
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
          ".rs-recent{order:-10000;flex:0 0 auto;display:flex;flex-direction:column;padding:2px 0 6px;margin:0 0 4px;border-bottom:.5px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1))}",
          ".rs-pinned{order:-20000}",
          ".rs-pinned-row[data-dragging='true']{opacity:.5}",
          ".rs-pinned-row[data-drop='before']{box-shadow:inset 0 2px 0 var(--dsw-alias-brand-primary,#4f9df7)}",
          ".rs-pinned-row[data-drop='after']{box-shadow:inset 0 -2px 0 var(--dsw-alias-brand-primary,#4f9df7)}",
          /* Workspace pin control and its resting indicator in the host header. */
          ".rs-workspace-pin{flex:none;display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;margin:0;padding:0;border:none;border-radius:4px;background:transparent;color:var(--dsw-alias-label-tertiary,#8a8f98);cursor:pointer}",
          ".rs-workspace-pin:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08));color:var(--dsw-alias-label-primary,#e8e8e8)}",
          ".rs-workspace-pin:focus-visible{outline:2px solid var(--dsw-alias-border-l3,rgba(255,255,255,.24));outline-offset:-2px}",
          ".rs-workspace-pin[data-pinned='true']{color:var(--dsw-alias-label-secondary,#cfd3d8)}",
          ".rs-workspace-pin-indicator{flex:none;display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;margin:0 2px 0 0;color:var(--dsw-alias-label-tertiary,#8a8f98);pointer-events:none}",
          '@media (hover:hover){[class*="_projectRow"]:hover .rs-workspace-pin-indicator{display:none}}',
          "@media (hover:none){.rs-workspace-pin-indicator{display:none}}",
          ".rs-recent-head{display:flex;align-items:center;gap:6px;width:100%;box-sizing:border-box;height:28px;margin:0;padding:0 10px 0 8px;border:none;border-radius:var(--dsw-radius-md,8px);background:transparent;color:var(--dsw-alias-label-secondary,#cfd3d8);font:inherit;font-size:12px;line-height:1.2;text-align:left;cursor:pointer}",
          ".rs-recent-head:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06))}",
          ".rs-recent-head:focus-visible{outline:2px solid var(--dsw-alias-border-l3,rgba(255,255,255,.24));outline-offset:-2px}",
          /* Leading slot: history by default, then the expand triangle on hover,
             exactly like the host's workspace header (folder -> chevron). */
          ".rs-recent-leading{flex:none;width:16px;height:20px;display:inline-flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-tertiary,#8a8f98)}",
          ".rs-recent-history{display:inline-flex;width:14px;height:14px}",
          ".rs-recent-chevron{display:none;width:12px;height:12px;color:var(--dsw-alias-label-caption,#adb2b8);transform:rotate(90deg);transition:transform .15s var(--ds-ease-in-out,ease)}",
          '.rs-recent[data-collapsed="true"] .rs-recent-chevron{transform:rotate(0)}',
          "@media (hover:hover){.rs-recent-head:hover .rs-recent-history{display:none}.rs-recent-head:hover .rs-recent-chevron{display:inline-flex}}",
          ".rs-recent-head:focus-visible .rs-recent-history{display:none}",
          ".rs-recent-head:focus-visible .rs-recent-chevron{display:inline-flex}",
          ".rs-recent-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}",
          ".rs-pinned-head .rs-recent-chevron{display:inline-flex}",
          ".rs-pinned-head-pin{flex:none;width:16px;height:20px;display:inline-flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-tertiary,#8a8f98)}",
          /* Sorting is disabled while the view order is Manual; a small pill says so. */
          ".rs-recent-manual{display:none;flex:none;align-items:center;height:16px;padding:0 5px;box-sizing:border-box;border:.5px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));border-radius:8px;color:var(--dsw-alias-label-tertiary,#8a8f98);font-size:10px;line-height:14px;white-space:nowrap}",
          '.rs-recent[data-manual="true"] .rs-recent-manual{display:inline-flex}',
          /* Per-session status marker in the leading cell, using the host's own
             StateDot visuals: spinner while running, a dot for attention. */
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
          /* Footer actions under the Recent rows: load one more batch or return
             to the initial five rows. */
          ".rs-recent-footer{display:flex;align-items:center;gap:14px;padding:2px 10px 0 28px}",
          ".rs-recent-more,.rs-recent-collapse{flex:none;margin:0;padding:4px 0;border:none;border-radius:4px;background:transparent;color:var(--dsw-alias-label-tertiary,#8a8f98);font:inherit;font-size:12px;line-height:16px;text-align:left;cursor:pointer}",
          ".rs-recent-more:hover,.rs-recent-collapse:hover{color:var(--dsw-alias-label-primary,#e8e8e8)}",
          ".rs-recent-more:focus-visible,.rs-recent-collapse:focus-visible{outline:2px solid var(--dsw-alias-border-l3,rgba(255,255,255,.24));outline-offset:2px}",
          '.rs-recent[data-collapsed="true"] .rs-recent-footer{display:none}',
          /* Recent rows copy the host session row: same 32px height, padding,
             title/age type, hover fill and current-session fill. The 16px leading
             cell carries the same status marker and keeps titles aligned with the
             main list; idle sessions leave it empty, exactly like the tree. */
          ".rs-recent-row{display:flex;align-items:center;gap:0;width:100%;box-sizing:border-box;height:32px;margin:0;padding:0 8px;padding-inline-start:calc(var(--dsh-sidebar-row-padding,12px) - var(--dsh-sidebar-paint-inset,0px));border:none;border-radius:var(--dsw-radius-md,8px);background:transparent;color:var(--dsw-alias-label-primary,#e8e8e8);font:inherit;text-align:left;cursor:pointer}",
          ".rs-recent-slot{flex:none;width:16px;height:20px;display:inline-flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-tertiary,#8a8f98)}",
          "@media (hover:hover){.rs-recent-row:hover{background-color:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06))}.rs-recent-row:hover .rs-recent-time{display:none}}",
          '.rs-recent-row[data-current="true"]{background-color:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06))}',
          ".rs-recent-row:focus-visible{outline:2px solid var(--dsw-alias-border-l3,rgba(255,255,255,.24));outline-offset:-2px}",
          ".rs-recent-title{flex:1;min-width:0;margin:0 6px 0 var(--dsh-sidebar-label-gap,6px);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px;line-height:20px;color:inherit}",
          ".rs-recent-time{flex:none;font-size:10px;line-height:16px;color:var(--dsw-alias-label-tertiary,#8a8f98);margin-inline-end:-1px;font-variant-numeric:tabular-nums}",
          /* Hover action of a Recent row: reveal the same Session in the tree. */
          ".rs-recent-show{flex:none;display:none;align-items:center;justify-content:center;width:20px;height:20px;margin:0;padding:0;border:none;border-radius:4px;background:transparent;color:var(--dsw-alias-label-tertiary,#8a8f98);cursor:pointer}",
          ".rs-recent-show:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08));color:var(--dsw-alias-label-primary,#e8e8e8)}",
          ".rs-recent-show:focus-visible{outline:2px solid var(--dsw-alias-border-l3,rgba(255,255,255,.24));outline-offset:-2px}",
          "@media (hover:hover){.rs-recent-row:hover .rs-recent-show,.rs-recent-row:focus-within .rs-recent-show{display:inline-flex}}",
          "@media (hover:none){.rs-recent-show{display:inline-flex}.rs-recent-row .rs-recent-time{display:none}}",
          /* A short, self-clearing highlight on the host row after a reveal. */
          ".rs-reveal-flash{animation:rs-reveal-flash 1.4s ease-out 1}",
          "@keyframes rs-reveal-flash{0%{box-shadow:inset 0 0 0 2px var(--dsw-alias-brand-primary,#4f9df7)}70%{box-shadow:inset 0 0 0 2px var(--dsw-alias-brand-primary,#4f9df7)}100%{box-shadow:inset 0 0 0 2px transparent}}",
          "@media (prefers-reduced-motion:reduce){.rs-reveal-flash{animation-duration:.01s}}",
        ].join("");

        var disposed = false;
        var observer = null;
        var cssTag = null;
        var runtime = {
          ctx: null,
          translate: null,
          translateTime: null,
          sessions: null,
          workspaces: null,
          statuses: null,
          ranks: null,
          ranksSessions: null,
          ranksWorkspaces: null,
          recentNode: null,
          recentSignature: "",
          recentCollapsed: false,
          recentExtra: 0,
          pinnedNode: null,
          pinnedSignature: "",
          pinnedCollapsed: false,
          pinnedOrder: [],
          pinnedWorkspaces: [],
          pinnedIds: [],
          pinnedDragId: null,
          viewManual: false,
        };
        runtime.recentCollapsed = readCollapsed();
        runtime.pinnedCollapsed = readPinnedCollapsed();
        runtime.pinnedOrder = readStringArray(PINNED_ORDER_KEY);
        runtime.pinnedWorkspaces = readStringArray(PINNED_WORKSPACES_KEY);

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

        /** The workspace section that owns a header row. */
        function owningSection(header) {
          if (header === null || header === undefined || typeof header.closest !== "function") return null;
          return header.closest('[class*="' + SECTION_TOKEN + '"]');
        }

        /** Every workspace header currently rendered, paired with its section. */
        function renderedGroups() {
          if (typeof document === "undefined") return [];
          var headers = document.querySelectorAll('[data-row-key^="' + HEADER_PREFIX + '"]');
          var groups = [];
          for (var i = 0; i < headers.length; i += 1) {
            var header = headers[i];
            var section = owningSection(header);
            if (section === null) continue;
            var key = header.getAttribute("data-row-key") || "";
            groups.push({
              header: header,
              section: section,
              key: key,
              id: key.slice(HEADER_PREFIX.length),
            });
          }
          return groups;
        }

        /** Session id carried by a row element (the row itself or its inner holder). */
        function rowSessionId(row) {
          if (row === null || row === undefined || typeof row.getAttribute !== "function") return null;
          var key = row.getAttribute("data-row-key");
          if (typeof key !== "string" || key.indexOf(SESSION_PREFIX) !== 0) {
            var holder = typeof row.querySelector === "function"
              ? row.querySelector('[data-row-key^="' + SESSION_PREFIX + '"]')
              : null;
            if (holder !== null) key = holder.getAttribute("data-row-key");
          }
          if (typeof key !== "string" || key.indexOf(SESSION_PREFIX) !== 0) return null;
          return key.slice(SESSION_PREFIX.length);
        }

        /** Paint one row's state attribute; returns 1 only when the DOM changed. */
        function writeRowState(row, state) {
          if (row === null || row === undefined || typeof row.getAttribute !== "function") return 0;
          var current = row.getAttribute(STATE_ATTR);
          if (state === null || state === undefined) {
            if (current === null) return 0;
            row.removeAttribute(STATE_ATTR);
            return 1;
          }
          if (current === state) return 0;
          row.setAttribute(STATE_ATTR, state);
          return 1;
        }

        /* ------------------------ recency ordering ------------------------- */

        function ready(snapshot) {
          if (snapshot === null || snapshot === undefined) return false;
          return snapshot.phase === undefined || snapshot.phase === "ready";
        }

        function statusFor(statuses, id) {
          if (statuses === null || statuses === undefined) return null;
          if (typeof statuses.get === "function") return statuses.get(id) || null;
          return statuses[id] || null;
        }

        /** Whether `child` is a path strictly inside `parent` (separator-aware). */
        function pathIsInside(parent, child) {
          if (child.length <= parent.length) return false;
          return child.indexOf(parent + "\\") === 0 || child.indexOf(parent + "/") === 0;
        }

        /**
         * Freshness per workspace: the newest usable session stamp, creation time
         * when nothing qualifies, and - for nested tree sections only - the best
         * value found anywhere in the subtree.
         */
        function rankWorkspaces(sessions, workspaces, subtree) {
          var ranks = new Map();
          if (sessions === null || sessions === undefined || workspaces === null || workspaces === undefined) return ranks;
          var byId = sessions.byId || {};
          var items = workspaces.items || [];
          var archived = new Set(workspaces.archivedSessionIds || []);
          var created = new Map();
          for (var i = 0; i < items.length; i += 1) {
            ranks.set(items[i].workspaceId, 0);
            created.set(items[i].workspaceId, items[i].createdAt);
          }
          for (var w = 0; w < items.length; w += 1) {
            var members = items[w].sessionIds || [];
            for (var s = 0; s < members.length; s += 1) {
              var session = byId[members[s]];
              if (session === undefined || session === null) continue;
              if (session.blank === true || session.origin === "subagent") continue;
              if (archived.has(session.id)) continue;
              var stamp = typeof session.updatedAt === "number" ? session.updatedAt : 0;
              if (stamp > (ranks.get(items[w].workspaceId) || 0)) ranks.set(items[w].workspaceId, stamp);
            }
          }
          ranks.forEach(function (value, id) {
            if (value !== 0) return;
            var createdAt = created.get(id);
            var parsed = typeof createdAt === "number" ? createdAt
              : (typeof createdAt === "string" ? Date.parse(createdAt) : NaN);
            if (Number.isFinite(parsed) && parsed > 0) ranks.set(id, parsed);
          });
          if (subtree !== true) return ranks;
          var paths = [];
          for (var p = 0; p < items.length; p += 1) {
            if (typeof items[p].path !== "string" || items[p].path === "") continue;
            var normalized = items[p].path.replace(/[\\/]+$/, "").toLowerCase();
            paths.push({
              id: items[p].workspaceId,
              path: normalized,
              depth: normalized.split(/[\\/]+/).length,
            });
          }
          paths.sort(function (left, right) { return right.depth - left.depth; });
          for (var deep = 0; deep < paths.length; deep += 1) {
            var best = ranks.get(paths[deep].id) || 0;
            for (var inner = 0; inner < paths.length; inner += 1) {
              if (paths[inner].id === paths[deep].id) continue;
              if (!pathIsInside(paths[deep].path, paths[inner].path)) continue;
              var candidate = ranks.get(paths[inner].id) || 0;
              if (candidate > best) best = candidate;
            }
            if (best > (ranks.get(paths[deep].id) || 0)) ranks.set(paths[deep].id, best);
          }
          return ranks;
        }

        /** Numeric `data-*` attribute, 0 when absent or not a number. */
        function numericAttribute(element, name) {
          var raw = element.getAttribute(name);
          if (raw === null || raw === "") return 0;
          var value = Number(raw);
          return Number.isFinite(value) ? value : 0;
        }

        /**
         * Apply freshness order to every sibling set of workspace groups, with
         * pinned Workspaces lifted above their siblings. Only changed values are
         * written, so a repeated pass is invisible.
         */
        function applyGroupOrder(groups, ranks, pinnedIds) {
          var pinned = Array.isArray(pinnedIds) ? pinnedIds : [];
          var pinnedIndex = new Map();
          pinned.forEach(function (id, index) { pinnedIndex.set(id, index); });
          var siblings = new Map();
          groups.forEach(function (group) {
            var parent = group.section.parentElement;
            if (parent === null || parent === undefined) return;
            var bucket = siblings.get(parent);
            if (bucket === undefined) {
              bucket = [];
              siblings.set(parent, bucket);
            }
            bucket.push(group);
          });
          var writes = 0;
          siblings.forEach(function (bucket, parent) {
            var hasPinned = false;
            for (var p = 0; p < bucket.length; p += 1) {
              if (pinnedIndex.has(bucket[p].id)) { hasPinned = true; break; }
            }
            if (bucket.length < 2 && !hasPinned) return;
            if (parent.getAttribute(ROOT_ATTR) !== "true") {
              parent.setAttribute(ROOT_ATTR, "true");
              writes += 1;
            }
            var ordered = bucket.slice().sort(function (left, right) {
              var leftLoose = left.id === "";
              var rightLoose = right.id === "";
              if (leftLoose !== rightLoose) return leftLoose ? 1 : -1;
              var leftPinned = pinnedIndex.has(left.id) ? pinnedIndex.get(left.id) : -1;
              var rightPinned = pinnedIndex.has(right.id) ? pinnedIndex.get(right.id) : -1;
              if (leftPinned !== rightPinned) {
                if (leftPinned === -1) return 1;
                if (rightPinned === -1) return -1;
                return leftPinned - rightPinned;
              }
              var leftBusy = numericAttribute(left.section, BUSY_RANK_ATTR);
              var rightBusy = numericAttribute(right.section, BUSY_RANK_ATTR);
              if (leftBusy !== rightBusy) return rightBusy - leftBusy;
              var leftRank = leftLoose ? -1 : (ranks.get(left.id) || 0);
              var rightRank = rightLoose ? -1 : (ranks.get(right.id) || 0);
              return rightRank - leftRank;
            });
            var unpinned = 0;
            for (var k = 0; k < ordered.length; k += 1) {
              var section = ordered[k].section;
              var pinnedAt = pinnedIndex.has(ordered[k].id) ? pinnedIndex.get(ordered[k].id) : -1;
              var wanted = pinnedAt === -1 ? String(unpinned++) : String(PINNED_GROUP_ORDER_BASE + pinnedAt);
              if (section.style.order !== wanted) {
                section.style.order = wanted;
                writes += 1;
              }
              if (section.getAttribute(RANK_ATTR) !== wanted) section.setAttribute(RANK_ATTR, wanted);
            }
          });
          return writes;
        }

        /**
         * Manual view order: the host owns the relative order, so only pinned
         * Workspaces get a flex order (above the Recent panel and their siblings).
         */
        function applyPinnedWorkspaceOrder(groups, pinnedIds) {
          var pinned = Array.isArray(pinnedIds) ? pinnedIds : [];
          if (pinned.length === 0) return 0;
          var writes = 0;
          for (var i = 0; i < groups.length; i += 1) {
            var group = groups[i];
            var index = pinned.indexOf(group.id);
            if (index === -1) continue;
            var parent = group.section.parentElement;
            if (parent === null || parent === undefined) continue;
            if (parent.getAttribute(ROOT_ATTR) !== "true") {
              parent.setAttribute(ROOT_ATTR, "true");
              writes += 1;
            }
            var wanted = String(PINNED_GROUP_ORDER_BASE + index);
            if (group.section.style.order !== wanted) {
              group.section.style.order = wanted;
              writes += 1;
            }
            if (group.section.getAttribute(RANK_ATTR) !== wanted) group.section.setAttribute(RANK_ATTR, wanted);
          }
          return writes;
        }

        /* ---------------------------- colours ------------------------------ */

        /**
         * Colour state per session id: waiting for the user, running, or
         * finished-unread; null means no colour.
         */
        function rowStates(sessions, statuses) {
          var byId = (sessions !== null && sessions !== undefined && sessions.byId) || {};
          var ids = Object.keys(byId);
          var states = {};
          for (var i = 0; i < ids.length; i += 1) {
            var id = ids[i];
            var session = byId[id];
            if (session === null || session === undefined) continue;
            if (session.blank === true || session.origin === "subagent") continue;
            var status = statusFor(statuses, id);
            var pending = status !== null && status.pendingInteraction ? status.pendingInteraction.kind : undefined;
            var waiting = pending === "approval" || pending === "plan-review" || pending === "question";
            var running = status !== null ? status.running === true : session.running === true;
            var unread = status !== null ? status.completionUnread === true : session.completed === true;
            if (waiting) states[id] = "waiting";
            else if (running) states[id] = "running";
            else if (unread) states[id] = "unread";
            else states[id] = null;
          }
          return states;
        }

        /* ----------------------------- passes ------------------------------ */

        /** True when at least one rendered group lives inside another group's section. */
        function groupsAreNested(groups) {
          for (var i = 0; i < groups.length; i += 1) {
            var parent = groups[i].section.parentElement;
            if (parent !== null && parent !== undefined && typeof parent.closest === "function"
              && parent.closest('[class*="' + SECTION_TOKEN + '"]') !== null) return true;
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
            runtime.ranks = rankWorkspaces(sessions, workspaces, subtree);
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
        function clearOrder(groups) {
          var writes = 0;
          var parents = new Set();
          for (var i = 0; i < groups.length; i += 1) {
            var section = groups[i].section;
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
          var groups = renderedGroups();
          runtime.viewManual = viewOrderIsManual();
          var pinned = runtime.pinnedWorkspaces;
          var writes = 0;
          if (groups.length > 0) {
            if (runtime.viewManual) {
              writes = clearOrder(groups);
              writes += applyPinnedWorkspaceOrder(groups, pinned);
            } else {
              var ranks = ranksNow(groupsAreNested(groups));
              if (ranks !== null) writes = applyGroupOrder(groups, ranks, pinned);
            }
          }
          /* The virtual groups follow the same pass: present exactly where groups are. */
          recentNow();
          paintRecentManual();
          pinnedNow();
          decorateWorkspaceHeaders();
          decorateWorkspacePicker();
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
          var states = rowStates(runtime.sessions, runtime.statuses);
          var rows = paintedRows();
          var writes = 0;
          for (var i = 0; i < rows.length; i += 1) {
            var row = rows[i];
            var id = rowSessionId(row);
            var wanted = id === null ? null : (states[id] || null);
            writes += writeRowState(row, wanted);
          }
          paintRecentRows();
          paintPinnedRows();
          /* A fork/reveal can drop the injected section while the chat keeps
             changing; recover it on the colour pass instead of waiting for a
             sidebar mutation that may never come. */
          ensureRecent();
          ensurePinned();
          decorateWorkspaceHeaders();
          decorateWorkspacePicker();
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

        function readPinnedCollapsed() {
          try { return window.localStorage.getItem(PINNED_COLLAPSED_KEY) === "1"; } catch (error) { return false; }
        }

        function writePinnedCollapsed(value) {
          try { window.localStorage.setItem(PINNED_COLLAPSED_KEY, value ? "1" : "0"); } catch (error) { /* memory only */ }
        }

        function readStringArray(key) {
          try {
            var raw = window.localStorage.getItem(key);
            if (typeof raw !== "string" || raw === "") return [];
            var parsed = JSON.parse(raw);
            if (!Array.isArray(parsed)) return [];
            var out = [];
            for (var i = 0; i < parsed.length; i += 1) {
              if (typeof parsed[i] === "string" && parsed[i] !== "" && out.indexOf(parsed[i]) === -1) out.push(parsed[i]);
            }
            return out;
          } catch (error) {
            return [];
          }
        }

        function writeStringArray(key, value) {
          try { window.localStorage.setItem(key, JSON.stringify(value)); } catch (error) { /* memory only */ }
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
          var max = typeof limit === "number" && limit > 0 ? limit : RECENT_PAGE;
          return out.slice(0, max);
        }

        /** Rows visible after `extra` "show more" batches (initial page is five). */
        function recentVisibleLimit(extra) {
          var batches = typeof extra === "number" && extra > 0 ? Math.floor(extra) : 0;
          return RECENT_PAGE * (1 + batches);
        }

        /** Effective manual order of the pinned Sessions: saved order, new pins first. */
        function orderPinnedIds(ids, saved) {
          var pinned = Array.isArray(ids) ? ids : [];
          var set = new Set(pinned);
          var out = [];
          var seen = new Set();
          if (Array.isArray(saved)) {
            for (var i = 0; i < saved.length; i += 1) {
              var savedId = saved[i];
              if (set.has(savedId) && !seen.has(savedId)) {
                seen.add(savedId);
                out.push(savedId);
              }
            }
          }
          var fresh = [];
          for (var j = 0; j < pinned.length; j += 1) {
            if (!seen.has(pinned[j])) {
              seen.add(pinned[j]);
              fresh.push(pinned[j]);
            }
          }
          return fresh.concat(out);
        }

        /** Move one id before/after another; unknown targets append the id. */
        function movePinnedId(ids, dragId, targetId, after) {
          var out = Array.isArray(ids) ? ids.slice() : [];
          if (dragId === targetId) return out;
          var from = out.indexOf(dragId);
          if (from === -1) return out;
          out.splice(from, 1);
          var to = out.indexOf(targetId);
          if (to === -1) {
            out.push(dragId);
            return out;
          }
          if (after) to += 1;
          out.splice(to, 0, dragId);
          return out;
        }

        /**
         * Workspace-picker order: pinned root workspaces, then pinned nested
         * workspaces (both in sidebar display order), then every unpinned
         * workspace in the host's default order.
         */
        function orderedWorkspacePickerIds(items, pinnedIds, options) {
          var list = Array.isArray(items) ? items : [];
          var pinned = Array.isArray(pinnedIds) ? pinnedIds : [];
          var manual = !!(options && options.manual === true);
          var ranks = options && options.ranks ? options.ranks : null;
          var busy = options && options.busy ? options.busy : null;
          var indexOf = new Map();
          var children = new Map();
          for (var i = 0; i < list.length; i += 1) {
            indexOf.set(list[i].workspaceId, i);
            var ancestors = workspaceAncestors(list, list[i].workspaceId);
            var parent = ancestors.length > 0 ? ancestors[0] : "";
            var siblings = children.get(parent);
            if (siblings === undefined) {
              siblings = [];
              children.set(parent, siblings);
            }
            siblings.push(list[i].workspaceId);
          }
          var sorted = new Map();
          children.forEach(function (ids, parent) {
            sorted.set(parent, ids.slice().sort(function (left, right) {
              var leftPinned = pinned.indexOf(left);
              var rightPinned = pinned.indexOf(right);
              if (leftPinned !== rightPinned) {
                if (leftPinned === -1) return 1;
                if (rightPinned === -1) return -1;
                return leftPinned - rightPinned;
              }
              if (!manual) {
                var leftBusy = busy !== null && typeof busy.get === "function" ? (busy.get(left) || 0) : 0;
                var rightBusy = busy !== null && typeof busy.get === "function" ? (busy.get(right) || 0) : 0;
                if (leftBusy !== rightBusy) return rightBusy - leftBusy;
                var leftRank = ranks !== null && typeof ranks.get === "function" ? (ranks.get(left) || 0) : 0;
                var rightRank = ranks !== null && typeof ranks.get === "function" ? (ranks.get(right) || 0) : 0;
                if (leftRank !== rightRank) return rightRank - leftRank;
              }
              return (indexOf.get(left) || 0) - (indexOf.get(right) || 0);
            }));
          });
          var roots = sorted.get("") || [];
          var rootSet = new Set(roots);
          var displayOrder = roots.slice();
          var collect = function (parentId) {
            var ids = sorted.get(parentId) || [];
            for (var n = 0; n < ids.length; n += 1) {
              displayOrder.push(ids[n]);
              collect(ids[n]);
            }
          };
          for (var r = 0; r < roots.length; r += 1) collect(roots[r]);
          var pinnedSet = new Set(pinned);
          var pinnedRoots = displayOrder.filter(function (id) {
            return pinnedSet.has(id) && rootSet.has(id);
          });
          var pinnedNested = displayOrder.filter(function (id) {
            return pinnedSet.has(id) && !rootSet.has(id);
          });
          var unpinned = [];
          for (var u = 0; u < list.length; u += 1) {
            if (!pinnedSet.has(list[u].workspaceId)) unpinned.push(list[u].workspaceId);
          }
          return pinnedRoots.concat(pinnedNested, unpinned);
        }

        /** Inline flex orders that make the picker follow `orderedIds`. */
        function workspacePickerOrders(items, orderedIds) {
          var list = Array.isArray(items) ? items : [];
          var ordered = Array.isArray(orderedIds) ? orderedIds : [];
          var desired = new Map();
          for (var i = 0; i < ordered.length; i += 1) desired.set(ordered[i], i);
          var out = [];
          var differs = false;
          for (var j = 0; j < list.length; j += 1) {
            var target = desired.has(list[j].workspaceId) ? desired.get(list[j].workspaceId) : j;
            if (target !== j) differs = true;
            out.push(String(target));
          }
          if (differs) return out;
          var clear = [];
          for (var k = 0; k < list.length; k += 1) clear.push("");
          return clear;
        }

        /** Translate a host workspace time template, falling back to our own. */
        function timeWord(key, fallbackKey, n) {
          var params = { n: n };
          if (runtime.translateTime !== null && runtime.translateTime !== undefined) {
            try {
              var host = runtime.translateTime(key, params);
              if (typeof host === "string" && host !== "" && host !== key) return host;
            } catch (error) { /* fall through to our dictionary */ }
          }
          var template = translate(fallbackKey);
          if (typeof template !== "string" || template === "") return String(n);
          return template.indexOf("{n}") !== -1 ? template.replace("{n}", String(n)) : n + template;
        }

        function timeNowText() {
          if (runtime.translateTime !== null && runtime.translateTime !== undefined) {
            try {
              var host = runtime.translateTime("time.now");
              if (typeof host === "string" && host !== "" && host !== "time.now") return host;
            } catch (error) { /* fall through */ }
          }
          return translate("recent.now");
        }

        /**
         * Compact age matching the host session list exactly: now / NNmin /
         * NNh / NNd / NNmo / NNy. Bucketing comes from the host's relativeTime
         * helper when available, and the words come from the host workspace
         * locale (time.*), so a host locale change is followed automatically.
         */
        function timeText(updatedAt, now) {
          if (typeof updatedAt !== "number" || !Number.isFinite(updatedAt) || updatedAt <= 0) return "";
          var reference = typeof now === "number" ? now : Date.now();
          var delta = Math.max(0, reference - updatedAt);
          var bucket = null;
          if (primitives !== null && primitives !== undefined && typeof primitives.relativeTime === "function") {
            try { bucket = primitives.relativeTime(updatedAt, reference); } catch (error) { bucket = null; }
          }
          if (bucket === null || bucket === undefined) {
            var minute = 60000;
            var hour = 3600000;
            var day = 86400000;
            if (delta < minute) bucket = { unit: "now", n: 0 };
            else if (delta < hour) bucket = { unit: "minutes", n: Math.floor(delta / minute) };
            else if (delta < day) bucket = { unit: "hours", n: Math.floor(delta / hour) };
            else if (delta < 30 * day) bucket = { unit: "days", n: Math.floor(delta / day) };
            else if (delta < 365 * day) bucket = { unit: "months", n: Math.floor(delta / (30 * day)) };
            else bucket = { unit: "years", n: Math.floor(delta / (365 * day)) };
          }
          var unit = bucket !== null && bucket !== undefined ? bucket.unit : "now";
          var n = bucket !== null && bucket !== undefined ? bucket.n : 0;
          if (unit === "now") return timeNowText();
          if (unit === "minutes") return timeWord("time.minutes", "recent.minutes", n);
          if (unit === "hours") return timeWord("time.hours", "recent.hours", n);
          if (unit === "days") return timeWord("time.days", "recent.days", n);
          if (unit === "months") return timeWord("time.months", "recent.months", n);
          if (unit === "years") return timeWord("time.years", "recent.years", n);
          return timeNowText();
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

        /** Workspace ids nested inside `workspaceId`, nearest first (path based). */
        function workspaceAncestors(items, workspaceId) {
          var target = null;
          for (var i = 0; i < items.length; i += 1) {
            if (items[i].workspaceId === workspaceId) { target = items[i]; break; }
          }
          if (target === null || target === undefined || typeof target.path !== "string" || target.path === "") return [];
          var targetPath = target.path.replace(/[\\/]+$/, "").toLowerCase();
          var ancestors = [];
          for (var j = 0; j < items.length; j += 1) {
            if (items[j].workspaceId === workspaceId) continue;
            if (typeof items[j].path !== "string" || items[j].path === "") continue;
            var candidate = items[j].path.replace(/[\\/]+$/, "").toLowerCase();
            if (!pathIsInside(candidate, targetPath)) continue;
            ancestors.push({ id: items[j].workspaceId, depth: candidate.split(/[\\/]+/).length });
          }
          ancestors.sort(function (left, right) { return right.depth - left.depth; });
          return ancestors.map(function (item) { return item.id; });
        }

        /** Workspace that carries `sessionId` in the current snapshot, or null. */
        function owningWorkspaceId(sessionId) {
          var items = (runtime.workspaces !== null && runtime.workspaces !== undefined && runtime.workspaces.items) || [];
          for (var i = 0; i < items.length; i += 1) {
            if ((items[i].sessionIds || []).indexOf(sessionId) !== -1) return items[i].workspaceId;
          }
          return null;
        }

        function headerForWorkspace(workspaceId) {
          if (typeof document === "undefined" || typeof workspaceId !== "string") return null;
          try {
            return document.querySelector('[data-row-key="workspace:' + workspaceId + '"]');
          } catch (error) {
            return null;
          }
        }

        function sessionRowById(sessionId) {
          if (typeof document === "undefined") return null;
          try {
            return document.querySelector('[data-row-key="session:' + sessionId + '"]');
          } catch (error) {
            return null;
          }
        }

        /** Expand the owning (and rendered ancestor) groups, scroll to the row, flash it. */
        function revealSessionInTree(sessionId, depth) {
          if (typeof document === "undefined" || typeof sessionId !== "string") return false;
          var level = typeof depth === "number" ? depth : 0;
          var row = sessionRowById(sessionId);
          var workspaceId = owningWorkspaceId(sessionId);
          var expanded = new Set();
          var toggled = false;
          for (var attempt = 0; row === null && workspaceId !== null && attempt < 12; attempt += 1) {
            var header = headerForWorkspace(workspaceId);
            if (header === null) {
              var items = (runtime.workspaces !== null && runtime.workspaces !== undefined && runtime.workspaces.items) || [];
              var ancestors = workspaceAncestors(items, workspaceId);
              for (var a = 0; a < ancestors.length; a += 1) {
                var ancestorHeader = headerForWorkspace(ancestors[a]);
                if (ancestorHeader !== null) { header = ancestorHeader; break; }
              }
            }
            if (header === null || expanded.has(header)) break;
            if (header.getAttribute("aria-expanded") !== "false") break;
            expanded.add(header);
            header.click();
            toggled = true;
            row = sessionRowById(sessionId);
          }
          if (row === null) {
            /* React may commit the expansion one microtask later; retry a few times. */
            if (toggled && level < 4 && typeof queueMicrotask === "function") {
              queueMicrotask(function () { revealSessionInTree(sessionId, level + 1); });
            }
            return false;
          }
          /* Select (open) the Session first, then re-query: the host may recreate the row. */
          openSession(sessionId);
          var selected = sessionRowById(sessionId);
          if (selected !== null) row = selected;
          try { row.focus(); } catch (error) { /* not focusable in this host */ }
          try { row.scrollIntoView({ block: "nearest" }); } catch (error) { /* older engines */ }
          flashSessionRow(row);
          return true;
        }

        /** Self-clearing outline so the eye lands on the revealed row. */
        function flashSessionRow(row) {
          if (row === null || row === undefined || typeof row.classList !== "function") return;
          if (typeof row.__rsFlashClear === "function") row.removeEventListener("animationend", row.__rsFlashClear);
          row.classList.remove("rs-reveal-flash");
          void row.offsetWidth;
          row.classList.add("rs-reveal-flash");
          var clear = function () {
            row.classList.remove("rs-reveal-flash");
            row.removeEventListener("animationend", clear);
            row.__rsFlashClear = null;
          };
          row.__rsFlashClear = clear;
          row.addEventListener("animationend", clear);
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
          var row = document.createElement("div");
          row.className = "rs-recent-row";
          row.setAttribute("role", "button");
          row.setAttribute("tabindex", "0");
          row.setAttribute("data-rs-recent-row", item.id);
          row.setAttribute("title", item.title);
          var slot = document.createElement("span");
          slot.className = "rs-recent-slot";
          slot.setAttribute("aria-hidden", "true");
          slot.setAttribute("data-kind", "");
          var title = document.createElement("span");
          title.className = "rs-recent-title";
          title.textContent = item.title;
          var time = document.createElement("span");
          time.className = "rs-recent-time";
          time.textContent = timeText(item.updatedAt, now);
          var revealLabel = translate("recent.reveal");
          var show = document.createElement("button");
          show.type = "button";
          show.className = "rs-recent-show";
          show.setAttribute("aria-label", revealLabel);
          show.setAttribute("title", revealLabel);
          show.innerHTML = '<svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 3v10M3 6.5h4M3 11h4M9 4.5h4M9 11h4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';
          show.addEventListener("click", function (event) {
            if (event !== undefined && typeof event.preventDefault === "function") event.preventDefault();
            if (event !== undefined && typeof event.stopPropagation === "function") event.stopPropagation();
            revealSessionInTree(item.id);
          });
          row.appendChild(slot);
          row.appendChild(title);
          row.appendChild(time);
          row.appendChild(show);
          row.addEventListener("click", function () { openSession(item.id); });
          row.addEventListener("keydown", function (event) {
            if (event === undefined || (event.key !== "Enter" && event.key !== " ")) return;
            if (event.target !== row) return;
            if (typeof event.preventDefault === "function") event.preventDefault();
            openSession(item.id);
          });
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

        /** Rebuild the header, rows and footer inside one stable root element. */
        function fillRecent(root, items, hasMore) {
          while (root.firstChild !== null && root.firstChild !== undefined) root.removeChild(root.firstChild);
          root.setAttribute("aria-label", translate("recent.aria"));
          if (runtime.recentCollapsed) root.setAttribute("data-collapsed", "true");
          else root.removeAttribute("data-collapsed");

          var head = document.createElement("button");
          head.type = "button";
          head.className = "rs-recent-head";
          head.setAttribute("aria-expanded", runtime.recentCollapsed ? "false" : "true");
          head.innerHTML = '<span class="rs-recent-leading" aria-hidden="true">' + HISTORY_ICON + TRIANGLE_ICON + '</span>';
          var label = document.createElement("span");
          label.className = "rs-recent-label";
          label.textContent = translate("recent.title");
          head.appendChild(label);
          var manual = document.createElement("span");
          manual.className = "rs-recent-manual";
          manual.setAttribute("data-rs-recent-manual", "true");
          manual.textContent = translate("recent.manual.badge");
          head.appendChild(manual);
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

          if (!hasMore && runtime.recentExtra <= 0) return;
          var footer = document.createElement("div");
          footer.className = "rs-recent-footer";
          if (hasMore) {
            var more = document.createElement("button");
            more.type = "button";
            more.className = "rs-recent-more";
            more.textContent = translate("recent.more");
            more.addEventListener("click", function (event) {
              if (event !== undefined && typeof event.stopPropagation === "function") event.stopPropagation();
              runtime.recentExtra += 1;
              runtime.recentSignature = "";
              recentNow();
              focusRecentAction(".rs-recent-more", ".rs-recent-collapse");
            });
            footer.appendChild(more);
          }
          if (runtime.recentExtra > 0) {
            var collapse = document.createElement("button");
            collapse.type = "button";
            collapse.className = "rs-recent-collapse";
            collapse.textContent = translate("recent.collapse");
            collapse.addEventListener("click", function (event) {
              if (event !== undefined && typeof event.stopPropagation === "function") event.stopPropagation();
              runtime.recentExtra = 0;
              runtime.recentSignature = "";
              recentNow();
              focusRecentAction(".rs-recent-more", ".rs-recent-head");
            });
            footer.appendChild(collapse);
          }
          root.appendChild(footer);
        }

        /** Keep keyboard focus on the equivalent control after a rebuild. */
        function focusRecentAction(primary, fallback) {
          var node = runtime.recentNode;
          if (node === null || node === undefined || typeof node.querySelector !== "function") return;
          var target = node.querySelector(primary);
          if (target === null || target === undefined) target = node.querySelector(fallback);
          if (target !== null && target !== undefined && typeof target.focus === "function") {
            try { target.focus(); } catch (error) { /* not focusable */ }
          }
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
         * The leading marker state of one Recent row, matching the host row:
         * spinner while running, amber dot while waiting, green dot when finished
         * unread, and nothing at all for an idle session.
         */
        function recentRowStatusKind(state) {
          if (state === "running") return "ongoing";
          if (state === "waiting") return "warning";
          if (state === "unread") return "done";
          return "";
        }

        /** Repaint one row's leading status marker (idempotent). */
        function paintRecentRowStatus(row, kind) {
          if (row === null || row === undefined || typeof row.querySelector !== "function") return 0;
          var slot = row.querySelector(".rs-recent-slot");
          if (slot === null || slot === undefined) return 0;
          if (slot.getAttribute("data-kind") === kind) return 0;
          slot.setAttribute("data-kind", kind);
          while (slot.firstChild !== null && slot.firstChild !== undefined) slot.removeChild(slot.firstChild);
          if (kind === "") return 1;
          if (kind === "ongoing") {
            /* Same geometry and motion as the host's StateDot spinner. */
            slot.innerHTML = '<svg class="rs-dot-spinner" data-state="ongoing" width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><g class="rs-dot-spinner-motion"><circle class="rs-dot-spinner-track" cx="12" cy="12" r="9.5"/><circle class="rs-dot-spinner-arc" cx="12" cy="12" r="9.5"/></g></svg>';
          } else {
            slot.innerHTML = '<span class="rs-dot" data-state="' + kind + '"></span>';
          }
          return 1;
        }

        /**
         * Show the "Manual" badge while the view order suppresses group sorting.
         * The badge text and hint are localized; the root attribute drives CSS.
         */
        function paintRecentManual() {
          var node = runtime.recentNode;
          if (node === null || node === undefined || typeof node.querySelector !== "function") return 0;
          var badge = node.querySelector("[data-rs-recent-manual]");
          if (badge === null || badge === undefined) return 0;
          var manual = runtime.viewManual === true;
          var text = translate("recent.manual.badge");
          if (badge.textContent !== text) badge.textContent = text;
          var hint = translate("recent.manual.hint");
          if (manual) {
            if (badge.getAttribute("aria-label") !== hint) {
              badge.setAttribute("aria-label", hint);
              badge.setAttribute("title", hint);
            }
          } else {
            if (badge.getAttribute("title") !== null) badge.removeAttribute("title");
            if (badge.getAttribute("aria-label") !== null) badge.removeAttribute("aria-label");
          }
          var current = node.getAttribute("data-manual") === "true";
          if (current === manual) return 0;
          if (manual) node.setAttribute("data-manual", "true");
          else node.removeAttribute("data-manual");
          return 1;
        }

        /** Repaint state colours, ages and the current-session fill of a row list. */
        function paintRecentRowsIn(node) {
          if (node === null || node === undefined || node.isConnected !== true) return 0;
          if (!ready(runtime.sessions)) return 0;
          var states = rowStates(runtime.sessions, runtime.statuses);
          var byId = runtime.sessions.byId || {};
          var current = currentSessionId();
          var now = Date.now();
          var rows = node.querySelectorAll("[data-rs-recent-row]");
          var writes = 0;
          for (var i = 0; i < rows.length; i += 1) {
            var row = rows[i];
            var id = row.getAttribute("data-rs-recent-row");
            var wanted = id === null ? null : (states[id] || null);
            writes += writeRowState(row, wanted);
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
            writes += paintRecentRowStatus(row, recentRowStatusKind(wanted));
          }
          return writes;
        }

        /** Repaint the Recent section including its manual-order badge. */
        function paintRecentRows() {
          var writes = paintRecentRowsIn(runtime.recentNode);
          if (writes === 0 && (runtime.recentNode === null || runtime.recentNode === undefined)) return 0;
          writes += paintRecentManual();
          return writes;
        }

        /** Repaint the Pinned section without rebuilding it. */
        function paintPinnedRows() {
          return paintRecentRowsIn(runtime.pinnedNode);
        }

        /** Recreate the section when a host re-render dropped it; leave a live one alone. */
        function ensureRecent() {
          if (disposed) return 0;
          if (runtime.recentNode !== null && runtime.recentNode.isConnected === true) return 0;
          return recentNow();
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
          var entries = renderedGroups();
          if (entries.length === 0) { removeRecent(); return 0; }
          var container = topLevelContainer(entries);
          if (container === null) { removeRecent(); return 0; }
          if (container.getAttribute(ROOT_ATTR) !== "true") container.setAttribute(ROOT_ATTR, "true");
          if (!ready(runtime.sessions) || !ready(runtime.workspaces)) {
            /* Opening a fork briefly reports loading; keep the section and let a
               later pass repaint it rather than dropping it for that moment. */
            return 0;
          }

          var allItems = recentSessions(runtime.sessions, runtime.workspaces, Infinity);
          var items = allItems.slice(0, recentVisibleLimit(runtime.recentExtra));
          var hasMore = allItems.length > items.length;
          var signature = items.map(function (item) {
            return item.id + "\u0001" + item.title;
          }).join("\u0002") + "\u0003" + (runtime.recentCollapsed ? "1" : "0")
            + "\u0004" + translate("recent.title") + "\u0001" + translate("recent.aria")
            + "\u0005" + runtime.recentExtra + "\u0006" + (hasMore ? "1" : "0")
            + "\u0007" + translate("recent.more") + "\u0001" + translate("recent.collapse");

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

          if (signature === runtime.recentSignature && typeof node.querySelector === "function"
            && node.querySelector("[data-rs-recent-row]") !== null) {
            paintRecentRows();
            return 0;
          }
          fillRecent(node, items, hasMore);
          runtime.recentSignature = signature;
          paintRecentRows();
          return 1;
        }

        /* ---------------------------- pinned group ------------------------- */

        function pinnedItems(sessions, workspaces, order) {
          var ids = orderPinnedIds(
            workspaces !== null && workspaces !== undefined && Array.isArray(workspaces.pinnedSessionIds)
              ? workspaces.pinnedSessionIds : [],
            order);
          var byId = (sessions !== null && sessions !== undefined && sessions.byId) || {};
          var out = [];
          var visible = [];
          for (var i = 0; i < ids.length; i += 1) {
            var session = byId[ids[i]];
            if (session === null || session === undefined) continue;
            visible.push(ids[i]);
            var title = sessionTitle(session, ids[i]);
            if (session.blank === true && (typeof session.title !== "string" || session.title.trim() === "")) {
              title = translate("pinned.blankTitle");
            }
            out.push({
              id: ids[i],
              title: title,
              updatedAt: typeof session.updatedAt === "number" ? session.updatedAt : 0,
            });
          }
          runtime.pinnedIds = visible;
          return out;
        }

        function existingPinnedNodes() {
          var out = [];
          if (typeof document === "undefined") return out;
          try {
            var found = document.querySelectorAll('[data-rs-pinned="true"]');
            for (var i = 0; i < found.length; i += 1) out.push(found[i]);
          } catch (error) { /* nothing to deduplicate */ }
          return out;
        }

        function createPinnedRoot() {
          var root = document.createElement("div");
          root.className = "rs-recent rs-pinned";
          root.setAttribute("data-rs-pinned", "true");
          root.setAttribute(OWNER_ATTR, OWNER_TOKEN);
          root.setAttribute("role", "group");
          return root;
        }

        function removePinned() {
          runtime.pinnedNode = null;
          runtime.pinnedSignature = "";
          var nodes = existingPinnedNodes();
          for (var i = 0; i < nodes.length; i += 1) {
            try {
              if (typeof nodes[i].remove === "function") nodes[i].remove();
            } catch (error) { /* already detached */ }
          }
        }

        function clearPinnedDragState() {
          runtime.pinnedDragId = null;
          var node = runtime.pinnedNode;
          if (node === null || node === undefined || typeof node.querySelectorAll !== "function") return;
          var rows = node.querySelectorAll("[data-rs-pinned-row]");
          for (var i = 0; i < rows.length; i += 1) {
            rows[i].removeAttribute("data-dragging");
            rows[i].removeAttribute("data-drop");
          }
        }

        function reorderPinned(dragId, targetId, after) {
          if (typeof dragId !== "string" || typeof targetId !== "string" || dragId === targetId) return;
          var next = movePinnedId(runtime.pinnedIds, dragId, targetId, after);
          runtime.pinnedIds = next;
          runtime.pinnedOrder = next;
          writeStringArray(PINNED_ORDER_KEY, next);
          runtime.pinnedSignature = "";
          pinnedNow();
          var node = runtime.pinnedNode;
          if (node === null || node === undefined || typeof node.querySelector !== "function") return;
          var row = null;
          try { row = node.querySelector('[data-rs-pinned-row="' + dragId + '"]'); } catch (error) { row = null; }
          if (row !== null && row !== undefined && typeof row.focus === "function") {
            try { row.focus(); } catch (error) { /* not focusable */ }
          }
        }

        function pinnedRow(item, now) {
          var row = recentRow(item, now);
          row.className = "rs-recent-row rs-pinned-row";
          row.setAttribute("data-rs-pinned-row", item.id);
          row.setAttribute("draggable", "true");
          row.addEventListener("dragstart", function (event) {
            runtime.pinnedDragId = item.id;
            row.setAttribute("data-dragging", "true");
            if (event !== undefined && event.dataTransfer) {
              event.dataTransfer.effectAllowed = "move";
              try { event.dataTransfer.setData("text/plain", item.id); } catch (error) { /* ignore */ }
            }
          });
          row.addEventListener("dragend", function () { clearPinnedDragState(); });
          row.addEventListener("dragover", function (event) {
            if (runtime.pinnedDragId === null || runtime.pinnedDragId === item.id) return;
            if (event !== undefined && typeof event.preventDefault === "function") event.preventDefault();
            if (event !== undefined && event.dataTransfer) event.dataTransfer.dropEffect = "move";
            var after = false;
            if (event !== undefined && typeof row.getBoundingClientRect === "function") {
              var rect = row.getBoundingClientRect();
              after = event.clientY > rect.top + rect.height / 2;
            }
            row.setAttribute("data-drop", after ? "after" : "before");
          });
          row.addEventListener("dragleave", function () { row.removeAttribute("data-drop"); });
          row.addEventListener("drop", function (event) {
            var dragId = runtime.pinnedDragId;
            if (dragId === null || dragId === item.id) { clearPinnedDragState(); return; }
            if (event !== undefined && typeof event.preventDefault === "function") event.preventDefault();
            if (event !== undefined && typeof event.stopPropagation === "function") event.stopPropagation();
            var after = false;
            if (event !== undefined && typeof row.getBoundingClientRect === "function") {
              var rect = row.getBoundingClientRect();
              after = event.clientY > rect.top + rect.height / 2;
            }
            clearPinnedDragState();
            reorderPinned(dragId, item.id, after);
          });
          return row;
        }

        function fillPinned(root, items) {
          while (root.firstChild !== null && root.firstChild !== undefined) root.removeChild(root.firstChild);
          root.setAttribute("aria-label", translate("pinned.aria"));
          if (runtime.pinnedCollapsed) root.setAttribute("data-collapsed", "true");
          else root.removeAttribute("data-collapsed");

          var head = document.createElement("button");
          head.type = "button";
          head.className = "rs-recent-head rs-pinned-head";
          head.setAttribute("aria-expanded", runtime.pinnedCollapsed ? "false" : "true");
          head.innerHTML = '<span class="rs-recent-leading" aria-hidden="true">' + TRIANGLE_ICON + '</span>';
          var label = document.createElement("span");
          label.className = "rs-recent-label";
          label.textContent = translate("pinned.title");
          head.appendChild(label);
          var pin = document.createElement("span");
          pin.className = "rs-pinned-head-pin";
          pin.setAttribute("aria-hidden", "true");
          pin.innerHTML = PIN_SMALL_ICON;
          head.appendChild(pin);
          head.addEventListener("click", function (event) {
            if (event !== undefined && typeof event.stopPropagation === "function") event.stopPropagation();
            runtime.pinnedCollapsed = !runtime.pinnedCollapsed;
            writePinnedCollapsed(runtime.pinnedCollapsed);
            runtime.pinnedSignature = "";
            pinnedNow();
          });
          root.appendChild(head);

          var list = document.createElement("div");
          list.className = "rs-recent-list";
          var now = Date.now();
          for (var i = 0; i < items.length; i += 1) list.appendChild(pinnedRow(items[i], now));
          root.appendChild(list);
        }

        /** Recreate the pinned section when a host re-render dropped it. */
        function ensurePinned() {
          if (disposed) return 0;
          if (runtime.pinnedNode !== null && runtime.pinnedNode.isConnected === true) return 0;
          return pinnedNow();
        }

        /**
         * Keep the virtual "Pinned" group above Recent and the workspace groups.
         * Pinned workspaces follow Recent (and its separator) but lead the
         * ordinary workspace groups.
         * It exists only in the grouped views and only while sessions are pinned.
         */
        function pinnedNow() {
          if (disposed) return 0;
          var entries = renderedGroups();
          if (entries.length === 0) { removePinned(); return 0; }
          var container = topLevelContainer(entries);
          if (container === null) { removePinned(); return 0; }
          if (container.getAttribute(ROOT_ATTR) !== "true") container.setAttribute(ROOT_ATTR, "true");
          if (!ready(runtime.sessions) || !ready(runtime.workspaces)) return 0;

          var items = pinnedItems(runtime.sessions, runtime.workspaces, runtime.pinnedOrder);
          if (items.length === 0) { removePinned(); return 0; }
          var signature = items.map(function (item) {
            return item.id + "\u0001" + item.title;
          }).join("\u0002") + "\u0003" + (runtime.pinnedCollapsed ? "1" : "0")
            + "\u0004" + translate("pinned.title") + "\u0001" + translate("pinned.aria");

          var nodes = existingPinnedNodes();
          var ours = [];
          for (var n = 0; n < nodes.length; n += 1) {
            if (nodes[n].getAttribute(OWNER_ATTR) === OWNER_TOKEN) {
              ours.push(nodes[n]);
              continue;
            }
            try { nodes[n].remove(); } catch (error) { /* already detached */ }
          }

          var node = runtime.pinnedNode;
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
            node = createPinnedRoot();
            container.insertBefore(node, container.firstElementChild);
          }
          runtime.pinnedNode = node;

          if (signature === runtime.pinnedSignature && typeof node.querySelector === "function"
            && node.querySelector("[data-rs-pinned-row]") !== null) {
            paintPinnedRows();
            return 0;
          }
          fillPinned(node, items);
          runtime.pinnedSignature = signature;
          paintPinnedRows();
          return 1;
        }

        /* -------------------------- workspace pins ------------------------- */

        function workspaceById(workspaceId) {
          var items = (runtime.workspaces !== null && runtime.workspaces !== undefined && runtime.workspaces.items) || [];
          for (var i = 0; i < items.length; i += 1) {
            if (items[i].workspaceId === workspaceId) return items[i];
          }
          return null;
        }

        function toggleWorkspacePin(workspaceId) {
          if (workspaceId === null || workspaceId === undefined || workspaceById(workspaceId) === null) return;
          var list = runtime.pinnedWorkspaces.slice();
          var index = list.indexOf(workspaceId);
          if (index === -1) list.unshift(workspaceId);
          else list.splice(index, 1);
          runtime.pinnedWorkspaces = list;
          writeStringArray(PINNED_WORKSPACES_KEY, list);
          sortNow();
          paintNow();
        }

        /**
         * Add the pin button to every rendered workspace header and keep its
         * state (plus the resting pin indicator) in sync with our storage.
         */
        function decorateWorkspaceHeaders() {
          if (disposed || typeof document === "undefined" || !ready(runtime.workspaces)) return 0;
          var headers = [];
          try {
            headers = document.querySelectorAll('[data-row-key^="' + HEADER_PREFIX + '"]');
          } catch (error) { return 0; }
          var writes = 0;
          for (var i = 0; i < headers.length; i += 1) {
            var header = headers[i];
            var key = typeof header.getAttribute === "function" ? header.getAttribute("data-row-key") : null;
            if (typeof key !== "string" || key.indexOf(HEADER_PREFIX) !== 0) continue;
            var workspaceId = key.slice(HEADER_PREFIX.length);
            if (workspaceById(workspaceId) === null) continue;
            var pinned = runtime.pinnedWorkspaces.indexOf(workspaceId) !== -1;
            var actions = typeof header.querySelector === "function" ? header.querySelector('[class*="_rowActions"]') : null;
            if (actions !== null && actions !== undefined) {
              var button = header.querySelector("[data-rs-workspace-pin]");
              if (button !== null && button !== undefined && button.getAttribute(OWNER_ATTR) !== OWNER_TOKEN) {
                try { button.remove(); } catch (error) { /* already detached */ }
                button = null;
              }
              if (button === null || button === undefined) {
                button = document.createElement("button");
                button.type = "button";
                button.className = "rs-workspace-pin";
                button.setAttribute("data-rs-workspace-pin", workspaceId);
                button.setAttribute(OWNER_ATTR, OWNER_TOKEN);
                button.innerHTML = PIN_SMALL_ICON;
                button.addEventListener("click", function (event) {
                  if (event !== undefined && typeof event.preventDefault === "function") event.preventDefault();
                  if (event !== undefined && typeof event.stopPropagation === "function") event.stopPropagation();
                  var target = event !== undefined && event.currentTarget !== undefined ? event.currentTarget : this;
                  var targetId = target !== null && target !== undefined && typeof target.getAttribute === "function"
                    ? target.getAttribute("data-rs-workspace-pin") : null;
                  if (typeof targetId === "string" && targetId !== "") toggleWorkspacePin(targetId);
                });
                if (actions.firstChild !== null && actions.firstChild !== undefined) {
                  actions.insertBefore(button, actions.firstChild);
                } else if (typeof actions.appendChild === "function") {
                  actions.appendChild(button);
                }
                writes += 1;
              }
              if (button.getAttribute("data-rs-workspace-pin") !== workspaceId) {
                button.setAttribute("data-rs-workspace-pin", workspaceId);
                writes += 1;
              }
              var label = translate(pinned ? "pinned.unpinWorkspace" : "pinned.pinWorkspace");
              var flag = pinned ? "true" : "false";
              if (button.getAttribute("data-pinned") !== flag) { button.setAttribute("data-pinned", flag); writes += 1; }
              if (button.getAttribute("aria-pressed") !== flag) { button.setAttribute("aria-pressed", flag); writes += 1; }
              if (button.getAttribute("aria-label") !== label) { button.setAttribute("aria-label", label); writes += 1; }
              if (button.getAttribute("title") !== label) { button.setAttribute("title", label); writes += 1; }
            }
            var indicator = typeof header.querySelector === "function"
              ? header.querySelector("[data-rs-workspace-pinned-indicator]") : null;
            if (pinned) {
              if (indicator === null || indicator === undefined) {
                indicator = document.createElement("span");
                indicator.className = "rs-workspace-pin-indicator";
                indicator.setAttribute("data-rs-workspace-pinned-indicator", workspaceId);
                indicator.setAttribute("role", "img");
                indicator.setAttribute("aria-label", translate("pinned.workspaceIndicator"));
                indicator.setAttribute("title", translate("pinned.workspaceIndicator"));
                indicator.innerHTML = PIN_SMALL_ICON;
                var text = typeof header.querySelector === "function"
                  ? header.querySelector('[class*="_projectText"]') : null;
                if (text !== null && text !== undefined && text.parentElement === header) {
                  header.insertBefore(indicator, text.nextSibling);
                } else if (actions !== null && actions !== undefined) {
                  header.insertBefore(indicator, actions);
                } else if (typeof header.appendChild === "function") {
                  header.appendChild(indicator);
                }
                writes += 1;
              }
            } else if (indicator !== null && indicator !== undefined) {
              try { indicator.remove(); } catch (error) { /* already detached */ }
              writes += 1;
            }
          }
          return writes;
        }

        /** Busy-rank decoration currently rendered in the sidebar, by workspace id. */
        function workspaceBusyRanks() {
          var out = new Map();
          if (typeof document === "undefined") return out;
          var headers = [];
          try {
            headers = document.querySelectorAll('[data-row-key^="' + HEADER_PREFIX + '"]');
          } catch (error) { return out; }
          for (var i = 0; i < headers.length; i += 1) {
            var key = typeof headers[i].getAttribute === "function" ? headers[i].getAttribute("data-row-key") : null;
            if (typeof key !== "string" || key.indexOf(HEADER_PREFIX) !== 0) continue;
            var section = owningSection(headers[i]);
            if (section !== null && section !== undefined) {
              out.set(key.slice(HEADER_PREFIX.length), numericAttribute(section, BUSY_RANK_ATTR));
            }
          }
          return out;
        }

        /**
         * Lift pinned Workspaces in the open workspace-picker menu. The menu is
         * host-owned React DOM, so only flex `order` is touched; the original
         * item nodes and their click handlers stay intact.
         */
        function decorateWorkspacePicker() {
          if (disposed || typeof document === "undefined") return 0;
          var items = (runtime.workspaces !== null && runtime.workspaces !== undefined && runtime.workspaces.items) || [];
          if (items.length === 0) return 0;
          var groups = renderedGroups();
          var ranks = runtime.viewManual ? null : ranksNow(groupsAreNested(groups));
          var ordered = orderedWorkspacePickerIds(items, runtime.pinnedWorkspaces, {
            manual: runtime.viewManual,
            ranks: ranks,
            busy: workspaceBusyRanks(),
          });
          var orders = workspacePickerOrders(items, ordered);
          var surfaces = [];
          try { surfaces = document.querySelectorAll("[data-menu-popup]"); } catch (error) { return 0; }
          var writes = 0;
          for (var s = 0; s < surfaces.length; s += 1) {
            var surface = surfaces[s];
            if (typeof surface.querySelector !== "function") continue;
            if (surface.querySelector('[class*="_footer"]') === null) continue;
            var input = surface.querySelector("input");
            if (input !== null && input !== undefined && typeof input.value === "string" && input.value !== "") continue;
            var viewport = surface.querySelector('[class*="_viewport"]');
            if (viewport === null || viewport === undefined) continue;
            var wraps = [];
            var children = viewport.children || [];
            for (var c = 0; c < children.length; c += 1) {
              var child = children[c];
              if (child === null || child === undefined || child.nodeType !== 1) continue;
              var className = typeof child.className === "string" ? child.className : "";
              if (className.indexOf("_itemWrap") === -1) continue;
              wraps.push(child);
            }
            if (wraps.length !== items.length) continue;
            /* Guard against an unrelated menu of the same length: at least one
               visible workspace title must actually appear in its row. */
            var titled = 0;
            var matched = 0;
            for (var v = 0; v < wraps.length; v += 1) {
              var title = items[v] !== null && items[v] !== undefined && typeof items[v].title === "string"
                ? items[v].title.trim() : "";
              if (title === "") continue;
              titled += 1;
              var rowText = typeof wraps[v].textContent === "string" ? wraps[v].textContent : "";
              if (rowText.indexOf(title) !== -1) matched += 1;
            }
            if (titled > 0 && matched === 0) continue;
            for (var w = 0; w < wraps.length; w += 1) {
              if (wraps[w].style === undefined || wraps[w].style === null) continue;
              if (wraps[w].style.order !== orders[w]) {
                wraps[w].style.order = orders[w];
                writes += 1;
              }
            }
          }
          return writes;
        }

        function removeWorkspaceDecorations() {
          if (typeof document === "undefined") return;
          try {
            var buttons = document.querySelectorAll("[data-rs-workspace-pin]");
            for (var i = 0; i < buttons.length; i += 1) {
              if (typeof buttons[i].remove === "function") buttons[i].remove();
            }
            var indicators = document.querySelectorAll("[data-rs-workspace-pinned-indicator]");
            for (var j = 0; j < indicators.length; j += 1) {
              if (typeof indicators[j].remove === "function") indicators[j].remove();
            }
            var wraps = document.querySelectorAll('[class*="_itemWrap"]');
            for (var w = 0; w < wraps.length; w += 1) {
              if (wraps[w].style !== undefined && wraps[w].style !== null && wraps[w].style.order !== "") {
                wraps[w].style.order = "";
              }
            }
          } catch (error) { /* best effort */ }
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
          removeWorkspaceDecorations();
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
            var key = typeof element.getAttribute === "function" ? element.getAttribute("data-row-key") : null;
            if (typeof key === "string" && key.indexOf(HEADER_PREFIX) === 0) return true;
            /* A view switch can insert or remove a whole container at once; the
               MutationObserver then reports only that container, not its sections. */
            if (typeof element.querySelector === "function"
              && element.querySelector('[class*="' + SECTION_TOKEN + '"],[data-row-key^="' + HEADER_PREFIX + '"]') !== null) {
              return true;
            }
            return false;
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

        function elementInPicker(node) {
          var element = node;
          if (element === null || element === undefined) return false;
          if (element.nodeType !== 1) element = element.parentElement;
          if (element === null || element === undefined || typeof element.closest !== "function") return false;
          try {
            if (element.closest("[data-menu-popup]") !== null) return true;
            return typeof element.querySelector === "function"
              && element.querySelector("[data-menu-popup]") !== null;
          } catch (error) {
            return false;
          }
        }

        function recordsTouchPicker(records) {
          var list = Array.isArray(records) ? records : [];
          for (var i = 0; i < list.length; i += 1) {
            var record = list[i];
            if (record === null || record === undefined) continue;
            if (elementInPicker(record.target)) return true;
            var added = record.addedNodes || [];
            for (var j = 0; j < added.length; j += 1) {
              if (elementInPicker(added[j])) return true;
            }
            var removed = record.removedNodes || [];
            for (var k = 0; k < removed.length; k += 1) {
              if (elementInPicker(removed[k])) return true;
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
            var detached = (runtime.recentNode !== null && runtime.recentNode.isConnected !== true)
              || (runtime.pinnedNode !== null && runtime.pinnedNode.isConnected !== true);
            if (!detached && !recordsTouchSidebar(records)) {
              /* Workspace-picker menus are host-owned React portals. */
              if (recordsTouchPicker(records)) decorateWorkspacePicker();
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
          runtime.translateTime = null;
          try {
            if (ctx.locale !== null && ctx.locale !== undefined && typeof ctx.locale.bind === "function") {
              runtime.translate = ctx.locale.bind(NS);
              try { runtime.translateTime = ctx.locale.bind("workspace"); } catch (error) { runtime.translateTime = null; }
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
              removePinned();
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

        /* Test hooks: pure functions, no DOM required except applyGroupOrder. */
        exports.__test = {
          rankWorkspaces: rankWorkspaces,
          applyGroupOrder: applyGroupOrder,
          clearOrder: clearOrder,
          viewOrderIsManual: viewOrderIsManual,
          rowStates: rowStates,
          recentRowStatusKind: recentRowStatusKind,
          recentSessions: recentSessions,
          recentVisibleLimit: recentVisibleLimit,
          orderPinnedIds: orderPinnedIds,
          movePinnedId: movePinnedId,
          orderedWorkspacePickerIds: orderedWorkspacePickerIds,
          workspacePickerOrders: workspacePickerOrders,
          applyPinnedWorkspaceOrder: applyPinnedWorkspaceOrder,
          pinnedItems: pinnedItems,
          timeText: timeText,
          owningSection: owningSection,
          rowSessionId: rowSessionId,
          elementInSidebar: elementInSidebar,
          workspaceAncestors: workspaceAncestors,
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
