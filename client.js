/**
 * 音乐语料库 — DSH Web client module (task-16).
 *
 * Contract constraints:
 *   - ModuleLoader id === package name (@local/partimento-lens).
 *   - No build chain: plain React.createElement, only `require('react')`.
 *   - No iframe, no absolute host/port, no dsh-client-* imports.
 *   - Right-hand sidebar is NOT used; the global left entry is
 *     `sidebar.panellist` and pairs with `main` via the same id `music-corpus`.
 *   - Every registration lives inside `ctx.slots.inject(...)` and is owned by
 *     one `ctx.effect(...)` cleanup.
 *
 * All requests are same-origin GETs to `/api/partimento/*`; responses are
 * `{ ok:true, data }` or `{ ok:false, error:{code,message,detail} }`.
 */

window.__ModuleLoader__.load({
  id: '@local/partimento-lens',
  factory: function createMusicCorpusClient(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useRef } = React;

    const API_BASE = '/api/partimento';
    const EMPTY = '—';
    const SYNTHETIC_CITE = '合成例 · 无书页出处';
    const EVENT_VIEW_NOTE = '事件视图，非雕版谱面：下表是逐事件事实，不渲染五线谱。';

    // ---------------------------------------------------------------- pure data helpers

    function isAbortError(error) {
      return Boolean(error) && (error.name === 'AbortError' || error.code === 'ABORT_ERR');
    }

    function safeArray(value) {
      return Array.isArray(value) ? value : [];
    }

    function normalizePitchText(value) {
      if (value === null || value === undefined) return '';
      return String(value).trim().replace(/[\s,，+]+/g, ' ').trim();
    }

    function isValidMaxHits(value) {
      const n = Number(value);
      return Number.isInteger(n) && n >= 1 && n <= 20;
    }

    function normalizeMaxHits(value) {
      if (value === null || value === undefined || value === '') return 5;
      if (!isValidMaxHits(value)) {
        const error = new RangeError(`maxHits 必须是 1–20 的整数，收到 ${String(value)}`);
        error.code = 'E_BAD_MAX_HITS';
        throw error;
      }
      return Number(value);
    }

    function buildSearchParams(form) {
      const source = form || {};
      const bass = normalizePitchText(source.bass);
      if (!bass) {
        const error = new Error('bass 必填：请输入低音音名序列，如 C3 D3 E3');
        error.code = 'E_BAD_REQUEST';
        throw error;
      }
      const params = { bass };
      const upper = normalizePitchText(source.upper);
      if (upper) params.upper = upper;
      params.maxHits = String(normalizeMaxHits(source.maxHits));
      params.includeSynthetic = source.includeSynthetic === false ? 'false' : 'true';
      return params;
    }

    function buildCounterpointParams(form) {
      const source = form || {};
      const bass = normalizePitchText(source.bass);
      if (!bass) {
        const error = new Error('bass 必填：请输入低音音名序列，如 C3 D3 E3');
        error.code = 'E_BAD_REQUEST';
        throw error;
      }
      const params = { bass };
      const upper = normalizePitchText(source.upper);
      if (upper) params.upper = upper;
      return params;
    }

    function apiUrl(path, params) {
      const query = params ? new URLSearchParams(params).toString() : '';
      return `${API_BASE}${path}${query ? `?${query}` : ''}`;
    }

    function normalizeHostname(value) {
      const host = String(value || '').trim().toLowerCase();
      return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
    }

    function isLoopbackHostname(hostname) {
      const host = normalizeHostname(hostname);
      return host === 'localhost' || host === '127.0.0.1' || host === '::1';
    }

    function apiBlockedReason(locationLike) {
      if (!locationLike) return null;
      if (locationLike.protocol === 'file:') {
        return '当前页面以 file: 协议加载，不能访问同源本地 API（/api/partimento）。请从 DSH Web 界面打开音乐语料库。';
      }
      if (locationLike.protocol !== 'http:' && locationLike.protocol !== 'https:') return null;
      const hostname = locationLike.hostname;
      // Browsers always provide hostname; a missing value is only possible in
      // test doubles, where there is no host to reject.
      if (!hostname || isLoopbackHostname(hostname)) return null;
      const shown = normalizeHostname(hostname) || String(hostname);
      return `当前页面主机 ${shown} 不是本机 loopback（仅支持 localhost、127.0.0.1、[::1]），Host 安全策略会拒绝 API 请求。已跳过所有 /api/partimento 请求，请从本机 DSH Web 界面打开音乐语料库。`;
    }

    function interpretResponse(response, payload) {
      const status = response && Number.isInteger(response.status) ? response.status : 0;
      const payloadError = payload && typeof payload === 'object' ? payload.error : null;
      const code = (payloadError && payloadError.code) || `HTTP_${status || 0}`;
      const message = (payloadError && payloadError.message) || `请求失败（HTTP ${status || '?'}）`;
      const detail = payloadError ? payloadError.detail : undefined;
      if (!response || !response.ok || !payload || payload.ok === false) {
        return { ok: false, error: { code, message, detail } };
      }
      return { ok: true, data: payload.data };
    }

    function describeError(error) {
      if (!error) return '未知错误';
      const code = error.code ? `${String(error.code)}: ` : '';
      const message = error.message ? String(error.message) : '请求失败';
      return `${code}${message}`;
    }

    async function fetchJson(path, params, signal) {
      const locationLike = typeof window !== 'undefined' ? window.location : null;
      const blocked = apiBlockedReason(locationLike);
      if (blocked) {
        const error = new Error(blocked);
        error.code = locationLike && locationLike.protocol === 'file:' ? 'E_FILE_PROTOCOL' : 'E_ENVIRONMENT';
        throw error;
      }

      let response;
      try {
        response = await fetch(apiUrl(path, params), {
          method: 'GET',
          credentials: 'same-origin',
          headers: { Accept: 'application/json' },
          signal,
        });
      } catch (cause) {
        if (isAbortError(cause)) throw cause;
        const error = new Error(`无法连接本地 API：${cause && cause.message ? cause.message : '网络错误'}`);
        error.code = 'E_NETWORK';
        throw error;
      }

      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }

      const result = interpretResponse(response, payload);
      if (!result.ok) {
        const error = new Error(result.error.message);
        error.code = result.error.code;
        error.detail = result.error.detail;
        error.status = response.status;
        throw error;
      }
      return result.data;
    }

    function countValue(value) {
      const n = Number(value);
      return Number.isFinite(n) ? n : 0;
    }

    function healthCards(health) {
      const source = health || {};
      return [
        { key: 'examples', label: '例', value: countValue(source.examples) },
        { key: 'bass_events', label: '低音事件', value: countValue(source.bass_events) },
        { key: 'slices', label: 'slices', value: countValue(source.slices) },
        { key: 'locators', label: 'locators', value: countValue(source.locators) },
        { key: 'pending', label: 'pending', value: countValue(source.pending) },
      ];
    }

    function corpusSizeNotice(health) {
      const total = health && Number.isInteger(health.examples) ? health.examples : null;
      if (total === 0) {
        return '当前语料为空。本面板只展示已有事实，不会用通用和声规则补全。';
      }
      if (total !== null && total <= 7) {
        return `当前语料很小（${total} 例）。任何“历史上常见/倾向于”的结论都超出这些数据支持范围。`;
      }
      return '当前语料规模有限；结果只描述本语料中实际出现的音关系。';
    }

    function formatFigure(figure) {
      if (figure === null || figure === undefined) return '无数字';
      const text = String(figure).trim();
      return text === '' ? '空（有框无数字）' : text;
    }

    const FIGURE_KIND_LABELS = {
      absent: '无数字',
      placeholder: '占位',
      single: '单数字',
      accidental: '变音数字',
      compound: '组合数字',
      extended: '延展数字',
    };

    function formatFigureKind(kind) {
      if (kind === null || kind === undefined || kind === '') return EMPTY;
      return FIGURE_KIND_LABELS[String(kind)] || String(kind);
    }

    function formatInterval(interval) {
      if (!interval || typeof interval !== 'object') return EMPTY;
      const semitones = Number.isInteger(interval.semitones)
        ? interval.semitones
        : (Number.isInteger(interval.semi) ? interval.semi : null);
      const diatonic = Number.isInteger(interval.diatonic)
        ? interval.diatonic
        : (Number.isInteger(interval.dia) ? interval.dia : null);
      if (semitones === null && diatonic === null) return EMPTY;
      const quality = interval.quality ? `（${String(interval.quality)}）` : '';
      return `${semitones === null ? '?' : semitones} 半音 / ${diatonic === null ? '?' : diatonic} 度${quality}`;
    }

    function formatPrevInterval(interval) {
      return formatInterval(interval);
    }

    function formatCitation(cite, synthetic) {
      if (synthetic || (cite && cite.synthetic)) return SYNTHETIC_CITE;
      if (!cite || typeof cite !== 'object') return '无出处';
      const display = typeof cite.display === 'string' ? cite.display.trim() : '';
      if (display) return display;
      const slug = cite.slug || cite.source_slug;
      const bookPage = Number.isInteger(cite.bookPage)
        ? cite.bookPage
        : (Number.isInteger(cite.book_page) ? cite.book_page : null);
      const pdfPage = Number.isInteger(cite.pdfPage)
        ? cite.pdfPage
        : (Number.isInteger(cite.pdf_page) ? cite.pdf_page : null);
      if (slug && bookPage !== null) {
        return `${slug} p.${bookPage}${pdfPage !== null ? `（PDF p.${pdfPage}）` : ''}`;
      }
      const text = typeof cite.text === 'string' ? cite.text.trim() : '';
      if (text) return text.replace(/^\[\[|\]\]$/g, '');
      return '无出处';
    }

    function locatorDisplay(locator) {
      if (!locator || typeof locator !== 'object') return EMPTY;
      const display = locator.display;
      return typeof display === 'string' && display.trim() ? display : EMPTY;
    }

    function formatResolveState(state) {
      if (state === null || state === undefined || state === '') return EMPTY;
      const labels = { resolved: '已解析', pending: '待处理', missing: '缺失' };
      return labels[String(state)] || String(state);
    }

    function formatMotion(kind) {
      if (kind === null || kind === undefined || kind === '') return EMPTY;
      const labels = { contrary: '反向', similar: '同向', oblique: '斜向', parallel: '平行' };
      return labels[String(kind)] || String(kind);
    }

    function formatConsonance(kind) {
      if (kind === null || kind === undefined || kind === '') return EMPTY;
      const labels = {
        perfect: '完全协和',
        imperfect: '不完全协和',
        dissonant: '不协和',
      };
      return labels[String(kind)] || String(kind);
    }

    function formatDissonance(kind) {
      if (kind === null || kind === undefined || kind === '') return EMPTY;
      const labels = { passing: '经过', neighbor: '辅助', suspension: '悬挂', retardation: '延留' };
      return labels[String(kind)] || String(kind);
    }

    function formatOptional(value) {
      if (value === null || value === undefined || value === '') return EMPTY;
      return String(value);
    }

    function exampleTitle(example) {
      if (!example || typeof example !== 'object') return '未命名谱例';
      const title = typeof example.title === 'string' ? example.title.trim() : '';
      return title || example.example_id || '未命名谱例';
    }

    function exampleMeta(example) {
      if (!example || typeof example !== 'object') return EMPTY;
      const parts = [];
      const key = example.key;
      if (typeof key === 'string' && key.trim()) parts.push(key.trim());
      else if (key && typeof key.label === 'string' && key.label) parts.push(key.label);
      else if (typeof example.mode === 'string' && example.mode) parts.push(example.mode);
      if (example.composer) parts.push(String(example.composer));
      if (example.work) parts.push(String(example.work));
      if (example.kind) parts.push(String(example.kind));
      return parts.length ? parts.join(' · ') : EMPTY;
    }

    function eventKey(event) {
      if (!event || typeof event !== 'object') return '';
      return event.id || event.bass_event_id || '';
    }

    function flattenSlices(example) {
      if (!example || typeof example !== 'object') return [];
      const events = safeArray(example.events);
      const byEvent = example.slicesByEvent && typeof example.slicesByEvent === 'object'
        ? example.slicesByEvent
        : {};
      const rows = [];
      for (const event of events) {
        const key = eventKey(event);
        for (const slice of safeArray(byEvent[key])) rows.push({ event, slice });
      }
      if (rows.length === 0) {
        for (const slice of Object.values(byEvent)) {
          for (const item of safeArray(slice)) rows.push({ event: null, slice: item });
        }
      }
      return rows;
    }

    function alignmentText(alignment) {
      if (alignment === null || alignment === undefined) return EMPTY;
      if (typeof alignment === 'string') return alignment;
      if (typeof alignment !== 'object') return String(alignment);
      const parts = [];
      if (Number.isInteger(alignment.q_index)) parts.push(`q${alignment.q_index}`);
      const bass = alignment.bass_seq ?? alignment.bass ?? alignment.note;
      if (bass !== null && bass !== undefined && bass !== '') parts.push(String(bass));
      const cost = alignment.cost ?? alignment.delta;
      if (cost !== null && cost !== undefined && cost !== '') parts.push(`Δ${String(cost)}`);
      return parts.length ? parts.join(' ') : EMPTY;
    }

    // ---------------------------------------------------------------- tiny icons

    function svgBase(children, size) {
      return h(
        'svg',
        {
          viewBox: '0 0 24 24',
          width: size || 18,
          height: size || 18,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
          style: { display: 'inline-block', verticalAlign: 'text-bottom', flex: '0 0 auto' },
        },
        children,
      );
    }

    function RefreshIcon() {
      return svgBase([
        h('path', { key: 'a', d: 'M20 11a8 8 0 1 0-2.35 5.65' }),
        h('path', { key: 'b', d: 'M20 4v7h-7' }),
      ]);
    }

    function MusicCorpusIcon({ size } = {}) {
      return svgBase([
        h('path', { key: 'staff', d: 'M6 8h12M6 12h12M6 16h12', opacity: 0.55 }),
        h('path', { key: 'stem', d: 'M12.5 16V7.5l4-1v8' }),
        h('ellipse', { key: 'n1', cx: 11.4, cy: 16.2, rx: 1.7, ry: 1.3, fill: 'currentColor', stroke: 'none' }),
        h('ellipse', { key: 'n2', cx: 15.4, cy: 14.7, rx: 1.7, ry: 1.3, fill: 'currentColor', stroke: 'none' }),
      ], size);
    }

    function SearchIcon() {
      return svgBase([
        h('circle', { key: 'c', cx: 11, cy: 11, r: 6 }),
        h('path', { key: 'l', d: 'M20 20l-4.2-4.2' }),
      ]);
    }

    function TableIcon() {
      return svgBase([
        h('rect', { key: 'r', x: 3.5, y: 5, width: 17, height: 14, rx: 2 }),
        h('path', { key: 'l1', d: 'M3.5 10h17M9 10v9' }),
      ]);
    }

    function CiteIcon() {
      return svgBase([
        h('path', { key: 'p', d: 'M7 4h7l4 4v12H7z' }),
        h('path', { key: 'l1', d: 'M14 4v4h4M10 12h5M10 16h5' }),
      ]);
    }

    // ---------------------------------------------------------------- shared UI

    const CSS_TEXT = `
      .pml-root {
        --pml-gap: 16px;
        color: var(--dsw-alias-label-primary);
        font-size: 14px;
        line-height: 1.55;
        max-width: 1120px;
        margin: 0 auto;
        padding: 4px 0 28px;
        display: grid;
        gap: var(--pml-gap);
      }
      .pml-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
      .pml-title { margin: 0 0 4px; font-size: 20px; line-height: 1.3; }
      .pml-sub { margin: 0; color: var(--dsw-alias-label-secondary); max-width: 72ch; }
      .pml-card { background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-lg); padding: 16px; min-width: 0; }
      .pml-card-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 12px; }
      .pml-h3 { margin: 0; font-size: 16px; line-height: 1.35; }
      .pml-h4 { margin: 0 0 8px; font-size: 14px; line-height: 1.35; }
      .pml-muted { color: var(--dsw-alias-label-secondary); }
      .pml-faint { color: var(--dsw-alias-label-tertiary); font-size: 12px; }
      .pml-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; overflow-wrap: anywhere; }
      .pml-btn {
        display: inline-flex; align-items: center; gap: 6px;
        background: var(--dsw-alias-bg-layer-2);
        color: var(--dsw-alias-label-primary);
        border: 1px solid var(--dsw-alias-border-l2);
        border-radius: var(--dsw-radius-md);
        padding: 6px 12px; font: inherit; line-height: 1.4; cursor: pointer;
      }
      .pml-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
      .pml-btn:disabled { cursor: progress; opacity: 0.65; }
      .pml-btn-small { padding: 4px 9px; font-size: 13px; }
      .pml-btn-primary { color: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); }
      .pml-btn:focus-visible, .pml-tab:focus-visible, .pml-input:focus-visible, .pml-select:focus-visible {
        outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px;
      }
      .pml-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 10px; }
      .pml-stat { border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-md); padding: 10px 12px; background: var(--dsw-alias-bg-layer-2); }
      .pml-stat-value { font-size: 22px; font-variant-numeric: tabular-nums; line-height: 1.2; }
      .pml-stat-label { color: var(--dsw-alias-label-secondary); font-size: 12px; }
      .pml-notice { border: 1px solid var(--dsw-alias-border-l2); border-left: 3px solid var(--dsw-alias-state-warn-label); border-radius: var(--dsw-radius-sm); padding: 8px 12px; color: var(--dsw-alias-label-secondary); }
      .pml-error { color: var(--dsw-alias-label-error); }
      .pml-tabs { display: flex; flex-wrap: wrap; gap: 2px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
      .pml-tab { border: 0; border-bottom: 2px solid transparent; background: transparent; color: var(--dsw-alias-label-secondary); padding: 9px 13px; font: inherit; cursor: pointer; }
      .pml-tab:hover { background: var(--dsw-alias-interactive-bg-hover); }
      .pml-tab[aria-selected="true"] { color: var(--dsw-alias-label-primary); border-bottom-color: var(--dsw-alias-brand-primary); }
      .pml-section:focus { outline: none; }
      .pml-table-wrap { overflow-x: auto; }
      .pml-table { width: 100%; border-collapse: collapse; font-size: 13px; }
      .pml-table caption { text-align: left; color: var(--dsw-alias-label-secondary); padding: 0 0 6px; }
      .pml-table th, .pml-table td { border-bottom: 1px solid var(--dsw-alias-border-l1); padding: 6px 8px; text-align: left; vertical-align: top; }
      .pml-table th { color: var(--dsw-alias-label-secondary); font-weight: 600; white-space: nowrap; }
      .pml-badge { display: inline-block; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-sm); padding: 0 6px; margin: 0 4px 4px 0; font-size: 12px; color: var(--dsw-alias-label-secondary); white-space: nowrap; }
      .pml-badge-warn { color: var(--dsw-alias-state-warn-label); border-color: var(--dsw-alias-state-warn-label); }
      .pml-badge-ok { color: var(--dsw-alias-state-success-primary); border-color: var(--dsw-alias-state-success-primary); }
      .pml-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
      .pml-item { border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-md); padding: 10px 12px; display: grid; gap: 6px; min-width: 0; }
      .pml-item[data-selected="true"] { border-color: var(--dsw-alias-brand-primary); }
      .pml-item-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
      .pml-item-title { margin: 0; font-size: 14px; overflow-wrap: anywhere; }
      .pml-actions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
      .pml-form { display: grid; gap: 12px; }
      .pml-form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 12px; align-items: end; }
      .pml-field { display: grid; gap: 4px; min-width: 0; }
      .pml-field > label { color: var(--dsw-alias-label-secondary); font-size: 13px; }
      .pml-input, .pml-select {
        box-sizing: border-box; width: 100%; min-width: 0;
        background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary);
        border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-sm);
        padding: 6px 8px; font: inherit;
      }
      .pml-check { display: inline-flex; gap: 8px; align-items: center; color: var(--dsw-alias-label-secondary); }
      .pml-hint { margin: 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; }
      .pml-chips { display: flex; flex-wrap: wrap; gap: 4px; }
      .pml-chip { border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-sm); padding: 1px 6px; font-size: 12px; background: var(--dsw-alias-bg-layer-2); }
      .pml-subsection { display: grid; gap: 10px; margin-top: 14px; }
      .pml-detail { display: grid; gap: 12px; }
      .pml-toolbar { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
      .pml-sr { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
      @media (max-width: 640px) {
        .pml-root { font-size: 13px; }
        .pml-title { font-size: 18px; }
        .pml-card { padding: 12px; }
        .pml-header { flex-direction: column; }
      }
    `;

    function ThemeStyle() {
      return h('style', null, CSS_TEXT);
    }

    function StatusLine({ state, what, onRetry }) {
      if (!state || state.phase === 'idle') return null;
      if (state.phase === 'blocked') return null;
      if (state.phase === 'loading') {
        return h('p', { role: 'status', className: 'pml-muted', 'aria-live': 'polite' }, `${what}加载中…`);
      }
      if (state.phase === 'error') {
        return h(
          'div',
          { role: 'alert', className: 'pml-error' },
          h('p', { style: { margin: '0 0 6px' } }, `${what}加载失败：${describeError(state.error)}`),
          onRetry
            ? h('button', { type: 'button', className: 'pml-btn pml-btn-small', onClick: onRetry }, '重新加载')
            : null,
        );
      }
      return null;
    }

    function DataBadges({ synthetic }) {
      if (!synthetic) return null;
      return h('span', { className: 'pml-badge pml-badge-warn' }, SYNTHETIC_CITE);
    }

    function Header({ onRefresh, busy, disabled }) {
      return h(
        'header',
        { className: 'pml-header' },
        h(
          'div',
          null,
          h('h2', { className: 'pml-title' }, '音乐语料库'),
          h(
            'p',
            { className: 'pml-sub' },
            '只读的本地 partimento 语料：浏览谱例、按低音序列检索、逐位置查看对位统计，并核对出处。',
          ),
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'pml-btn',
            onClick: onRefresh,
            disabled: busy || disabled,
            'aria-label': disabled
              ? '当前环境不可用，刷新已跳过'
              : '刷新健康统计、谱例库、详情与出处列表',
          },
          h(RefreshIcon),
          busy ? '刷新中…' : '刷新',
        ),
      );
    }

    function HealthSection({ state, onRefresh }) {
      const loading = state.phase === 'loading';
      const health = state.data || null;
      return h(
        'section',
        { className: 'pml-card', 'aria-labelledby': 'pml-health-title', 'aria-busy': loading ? 'true' : 'false' },
        h(
          'div',
          { className: 'pml-card-head' },
          h('h3', { className: 'pml-h3', id: 'pml-health-title' }, '健康统计'),
          health
            ? h(
                'span',
                { className: 'pml-faint' },
                `schema v${formatOptional(health.schema_user_version)} · 构建于 ${formatOptional(health.built_at)}`,
              )
            : null,
        ),
        h(StatusLine, { state, what: '健康统计', onRetry: onRefresh }),
        health
          ? h(
              'div',
              { className: 'pml-stats', role: 'list' },
              healthCards(health).map((card) =>
                h(
                  'div',
                  { key: card.key, className: 'pml-stat', role: 'listitem' },
                  h('div', { className: 'pml-stat-value' }, String(card.value)),
                  h('div', { className: 'pml-stat-label' }, card.label),
                ),
              ),
            )
          : null,
        health
          ? h(
              'p',
              { className: 'pml-faint', style: { margin: '10px 0 0' } },
              `数据库：${formatOptional(health.db)} · ngrams：${formatOptional(health.ngrams)} · pattern_rows：${formatOptional(health.pattern_rows)} · occurrence_rows：${formatOptional(health.occurrence_rows)}`,
            )
          : null,
      );
    }

    function CorpusNotes({ health, onRefresh, environmentMessage }) {
      return h(
        'div',
        { className: 'pml-card', style: { display: 'grid', gap: '10px' } },
        environmentMessage
          ? h('div', { className: 'pml-notice pml-error', role: 'alert' }, environmentMessage)
          : null,
        h('div', { className: 'pml-notice' }, corpusSizeNotice(health)),
        h(
          'div',
          { className: 'pml-notice' },
          '本轮没有范式判定：命中只表示低音序列相近，不要据此声称 prinner、cadence 或 regola。',
        ),
        h(
          'div',
          { className: 'pml-actions' },
          h('span', { className: 'pml-faint' }, '所有请求均为同源只读 GET；加载失败时显示错误码，不伪造数据。'),
          onRefresh
            ? h('button', { type: 'button', className: 'pml-btn pml-btn-small', onClick: onRefresh }, '重新统计')
            : null,
        ),
      );
    }

    function EventTable({ example }) {
      const events = safeArray(example.events);
      const byEvent = example.slicesByEvent && typeof example.slicesByEvent === 'object' ? example.slicesByEvent : {};
      return h(
        'div',
        { className: 'pml-table-wrap' },
        h(
          'table',
          { className: 'pml-table' },
          h('caption', null, `低音事件（${events.length}）`),
          h(
            'thead',
            null,
            h(
              'tr',
              null,
              ['#', '小节/拍', 'onset_q', 'dur_q', '低音', 'midi', '级数', '前音程', '数字', '数字类型', '方向', 'slices'].map((label) =>
                h('th', { key: label, scope: 'col' }, label),
              ),
            ),
          ),
          h(
            'tbody',
            null,
            events.length === 0
              ? h('tr', null, h('td', { colSpan: 12, className: 'pml-muted' }, '没有低音事件。'))
              : events.map((event) => {
                  const slices = safeArray(byEvent[eventKey(event)]);
                  return h(
                    'tr',
                    { key: eventKey(event) || String(event.seq) },
                    h('td', { className: 'pml-mono' }, formatOptional(event.seq)),
                    h('td', null, `${formatOptional(event.measure)}/${formatOptional(event.beat)}`),
                    h('td', { className: 'pml-mono' }, formatOptional(event.onset_q)),
                    h('td', { className: 'pml-mono' }, formatOptional(event.dur_q)),
                    h('td', { className: 'pml-mono' }, formatOptional(event.note)),
                    h('td', { className: 'pml-mono' }, formatOptional(event.midi)),
                    h('td', { className: 'pml-mono' }, formatOptional(event.degree)),
                    h('td', { className: 'pml-mono' }, formatPrevInterval(event.interval_prev)),
                    h('td', { className: 'pml-mono' }, formatFigure(event.figure)),
                    h('td', null, formatFigureKind(event.figure_kind)),
                    h('td', null, formatOptional(event.direction)),
                    h('td', { className: 'pml-mono' }, String(slices.length)),
                  );
                }),
          ),
        ),
      );
    }

    function SliceTable({ example }) {
      const rows = flattenSlices(example);
      return h(
        'div',
        { className: 'pml-table-wrap' },
        h(
          'table',
          { className: 'pml-table' },
          h('caption', null, `Slices（${rows.length}）`),
          h(
            'thead',
            null,
            h(
              'tr',
              null,
              ['事件', 'slice', 'offset_q', '声部/staff', '音', 'midi', '音程', '协和', '不协和类型', '运动', 'prep/res'].map((label) =>
                h('th', { key: label, scope: 'col' }, label),
              ),
            ),
          ),
          h(
            'tbody',
            null,
            rows.length === 0
              ? h('tr', null, h('td', { colSpan: 11, className: 'pml-muted' }, '没有 slice 数据。'))
              : rows.map(({ event, slice }, index) => {
                  const sliceId = slice && (slice.id || slice.slice_id) ? (slice.id || slice.slice_id) : `row-${index}`;
                  return h(
                    'tr',
                    { key: String(sliceId) },
                    h('td', { className: 'pml-mono' }, event ? `${formatOptional(event.seq)} · ${formatOptional(event.note)}` : EMPTY),
                    h('td', { className: 'pml-mono' }, formatOptional(slice && (slice.id || slice.slice_id))),
                    h('td', { className: 'pml-mono' }, formatOptional(slice && slice.offset_q)),
                    h('td', null, `${formatOptional(slice && slice.voice_id)} / ${formatOptional(slice && slice.staff)}`),
                    h('td', { className: 'pml-mono' }, formatOptional(slice && (slice.note || slice.pitch))),
                    h('td', { className: 'pml-mono' }, formatOptional(slice && slice.midi)),
                    h('td', { className: 'pml-mono' }, formatInterval(slice && slice.interval)),
                    h('td', null, formatConsonance(slice && slice.consonance)),
                    h('td', null, formatDissonance(slice && slice.dissonance_type)),
                    h('td', null, formatMotion(slice && slice.motion)),
                    h(
                      'td',
                      { className: 'pml-mono' },
                      `${formatOptional(slice && slice.prep)} / ${formatOptional(slice && slice.res)}`,
                    ),
                  );
                }),
          ),
        ),
      );
    }

    function ExampleDetail({ state, onRetry }) {
      if (!state || state.phase === 'idle') {
        return h('p', { className: 'pml-muted' }, '从谱例列表或检索结果选择一个例子，查看逐事件详情。');
      }
      if (state.phase === 'loading') {
        return h('p', { role: 'status', className: 'pml-muted' }, '谱例详情加载中…');
      }
      if (state.phase === 'error') {
        return h(
          'div',
          { role: 'alert', className: 'pml-error' },
          h('p', { style: { margin: '0 0 6px' } }, `谱例详情加载失败：${describeError(state.error)}`),
          onRetry ? h('button', { type: 'button', className: 'pml-btn pml-btn-small', onClick: onRetry }, '重试') : null,
        );
      }

      const payload = state.data || {};
      const example = payload.example && typeof payload.example === 'object' ? payload.example : payload;
      const synthetic = Boolean(example.synthetic || payload.synthetic);
      const cite = example.cite || payload.cite || null;
      const meta = example.meta && typeof example.meta === 'object' ? example.meta : example;

      return h(
        'div',
        { className: 'pml-detail' },
        h(
          'div',
          { className: 'pml-card-head' },
          h('h4', { className: 'pml-h4', style: { margin: 0 } }, exampleTitle(meta)),
          h('div', { className: 'pml-chips' }, h(DataBadges, { synthetic })),
        ),
        h(
          'p',
          { className: 'pml-muted', style: { margin: 0 } },
          `${exampleMeta(meta)} · 出处：${formatCitation(cite, synthetic)}`,
        ),
        h('div', { className: 'pml-notice' }, EVENT_VIEW_NOTE),
        h(EventTable, { example }),
        h(SliceTable, { example }),
      );
    }

    function ExampleItem({ example, selected, onOpen }) {
      const synthetic = Boolean(example.synthetic);
      const counts = example.counts && typeof example.counts === 'object' ? example.counts : {};
      const cite = formatCitation(example.cite, synthetic);
      return h(
        'li',
        { className: 'pml-item', 'data-selected': selected ? 'true' : 'false' },
        h(
          'div',
          { className: 'pml-item-head' },
          h('h4', { className: 'pml-item-title' }, exampleTitle(example)),
          h('div', { className: 'pml-chips' }, h(DataBadges, { synthetic })),
        ),
        h('p', { className: 'pml-muted', style: { margin: 0 } }, exampleMeta(example)),
        h(
          'p',
          { className: 'pml-faint', style: { margin: 0 } },
          `低音事件 ${countValue(counts.bass_events)} · slices ${countValue(counts.slices)} · 出处：${cite}`,
        ),
        h(
          'div',
          { className: 'pml-actions' },
          h(
            'button',
            {
              type: 'button',
              className: 'pml-btn pml-btn-small',
              onClick: () => onOpen(example.example_id),
              'aria-label': `查看谱例 ${example.example_id} 的逐事件详情`,
              'aria-pressed': selected ? 'true' : 'false',
            },
            selected ? '已选择' : '查看详情',
          ),
          h('span', { className: 'pml-faint pml-mono' }, example.example_id),
        ),
      );
    }

    function LibraryView({ examples, selectedId, detail, onSelect, onRetry }) {
      const items = examples.data ? safeArray(examples.data.examples) : [];
      return h(
        'section',
        { className: 'pml-card pml-section', role: 'tabpanel', id: 'pml-panel-library', 'aria-labelledby': 'pml-tab-library', tabIndex: -1 },
        h(
          'div',
          { className: 'pml-card-head' },
          h('h3', { className: 'pml-h3' }, '谱例库'),
          examples.data ? h('span', { className: 'pml-faint' }, `共 ${countValue(examples.data.total)} 例（列表按 example_id 升序）`) : null,
        ),
        h(StatusLine, { state: examples, what: '谱例库', onRetry }),
        examples.data && items.length === 0
          ? h('p', { className: 'pml-muted' }, '暂无谱例。')
          : null,
        items.length
          ? h(
              'ul',
              { className: 'pml-list' },
              items.map((example) =>
                h(ExampleItem, {
                  key: example.example_id,
                  example,
                  selected: selectedId === example.example_id,
                  onOpen: onSelect,
                }),
              ),
            )
          : null,
        h(
          'div',
          { className: 'pml-subsection' },
          h('h3', { className: 'pml-h3' }, '谱例详情'),
          h(ExampleDetail, { state: detail, onRetry }),
        ),
      );
    }

    function SearchResults({ state, onOpen }) {
      if (state.phase === 'idle') return null;
      if (state.phase === 'loading') return h('p', { role: 'status', className: 'pml-muted' }, '检索中…');
      if (state.phase === 'error') {
        return h('div', { role: 'alert', className: 'pml-error' }, `检索失败：${describeError(state.error)}`);
      }
      const data = state.data || {};
      const hits = safeArray(data.hits);
      if (hits.length === 0) {
        return h('p', { className: 'pml-muted' }, '没有命中。命中只表示低音序列相近，不代表范式判定。');
      }
      return h(
        'div',
        { className: 'pml-detail' },
        h(
          'p',
          { className: 'pml-muted', style: { margin: 0 } },
          `命中 ${hits.length} 条 · 索引 examples=${formatOptional(data.examples)} · bass_events=${formatOptional(data.bass_events)} · 耗时 ${formatOptional(data.took_ms)} ms`,
        ),
        h(
          'ul',
          { className: 'pml-list' },
          hits.map((hit, index) => {
            const synthetic = Boolean(hit.synthetic);
            const alignment = safeArray(hit.alignment);
            return h(
              'li',
              { key: hit.example_id || `hit-${index}`, className: 'pml-item' },
              h(
                'div',
                { className: 'pml-item-head' },
                h('h4', { className: 'pml-item-title' }, hit.example_id || `命中 ${index + 1}`),
                h('div', { className: 'pml-chips' }, h(DataBadges, { synthetic })),
              ),
              h(
                'p',
                { className: 'pml-faint', style: { margin: 0 } },
                `canonical=${formatOptional(hit.canonical)} · match=${formatOptional(hit.match)} · cost=${formatOptional(hit.cost)}`,
              ),
              alignment.length
                ? h(
                    'div',
                    { className: 'pml-chips' },
                    alignment.map((item, i) => h('span', { key: i, className: 'pml-chip pml-mono' }, alignmentText(item))),
                  )
                : null,
              h('p', { className: 'pml-muted', style: { margin: 0 } }, `出处：${formatCitation(hit.cite, synthetic)}`),
              h(
                'div',
                { className: 'pml-actions' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'pml-btn pml-btn-small',
                    onClick: () => onOpen(hit.example_id),
                    'aria-label': `打开谱例 ${hit.example_id} 的详情`,
                  },
                  '打开详情 →',
                ),
              ),
            );
          }),
        ),
      );
    }

    function SearchView({ form, setForm, state, formError, onSubmit, onOpen }) {
      return h(
        'section',
        { className: 'pml-card pml-section', role: 'tabpanel', id: 'pml-panel-search', 'aria-labelledby': 'pml-tab-search', tabIndex: -1 },
        h('h3', { className: 'pml-h3' }, '低音检索'),
        h(
          'p',
          { className: 'pml-muted', style: { marginTop: 4 } },
          '按低音音名序列检索例子；命中表示低音序列相近，不判定 prinner/cadence/regola。',
        ),
        h(
          'form',
          { className: 'pml-form', onSubmit },
          h(
            'div',
            { className: 'pml-form-grid' },
            h(
              'div',
              { className: 'pml-field' },
              h('label', { htmlFor: 'pml-search-bass' }, '低音序列（必填）'),
              h('input', {
                id: 'pml-search-bass',
                className: 'pml-input pml-mono',
                type: 'text',
                value: form.bass,
                placeholder: '例如 C3 D3 E3',
                autoComplete: 'off',
                spellCheck: false,
                required: true,
                'aria-describedby': 'pml-search-bass-hint',
                onChange: (event) => setForm({ ...form, bass: event.target.value }),
              }),
              h('p', { className: 'pml-hint', id: 'pml-search-bass-hint' }, '音名用空格或 + 分隔；至少 2 个音。'),
            ),
            h(
              'div',
              { className: 'pml-field' },
              h('label', { htmlFor: 'pml-search-upper' }, '上方音序列（可选）'),
              h('input', {
                id: 'pml-search-upper',
                className: 'pml-input pml-mono',
                type: 'text',
                value: form.upper,
                placeholder: '例如 C4 D4',
                autoComplete: 'off',
                spellCheck: false,
                onChange: (event) => setForm({ ...form, upper: event.target.value }),
              }),
            ),
            h(
              'div',
              { className: 'pml-field' },
              h('label', { htmlFor: 'pml-search-maxhits' }, 'maxHits（1–20）'),
              h('input', {
                id: 'pml-search-maxhits',
                className: 'pml-input',
                type: 'number',
                min: 1,
                max: 20,
                step: 1,
                value: form.maxHits,
                onChange: (event) => setForm({ ...form, maxHits: event.target.value }),
              }),
            ),
          ),
          h(
            'label',
            { className: 'pml-check', htmlFor: 'pml-search-synthetic' },
            h('input', {
              id: 'pml-search-synthetic',
              type: 'checkbox',
              checked: Boolean(form.includeSynthetic),
              onChange: (event) => setForm({ ...form, includeSynthetic: event.target.checked }),
            }),
            '包含合成例（synthetic；无书页出处）',
          ),
          formError ? h('p', { role: 'alert', className: 'pml-error', style: { margin: 0 } }, formError) : null,
          h(
            'div',
            { className: 'pml-actions' },
            h(
              'button',
              { type: 'submit', className: 'pml-btn pml-btn-primary', disabled: state.phase === 'loading' },
              h(SearchIcon),
              state.phase === 'loading' ? '检索中…' : '检索',
            ),
            h('span', { className: 'pml-faint' }, 'GET /search · 相对同源 · credentials: same-origin'),
          ),
        ),
        h(
          'div',
          { className: 'pml-subsection' },
          h('h4', { className: 'pml-h4' }, '结果'),
          h(SearchResults, { state, onOpen }),
        ),
      );
    }

    function CounterpointPosition({ position, insufficient }) {
      const bass = position.bass && typeof position.bass === 'object' ? position.bass : { name: position.bass };
      const figures = safeArray(position.figures);
      const motions = safeArray(position.motions);
      const intervals = safeArray(position.intervals);
      return h(
        'tr',
        null,
        h('td', { className: 'pml-mono' }, String(position.q_index)),
        h(
          'td',
          null,
          h('div', { className: 'pml-mono' }, formatOptional(bass.name)),
          h('div', { className: 'pml-faint' }, `级数 ${formatOptional(bass.degree)} · 数字 ${formatFigure(bass.figure)}（${formatFigureKind(bass.figure_kind)}）`),
        ),
        h(
          'td',
          null,
          intervals.length
            ? h(
                'div',
                { className: 'pml-chips' },
                intervals.map((interval, index) =>
                  h(
                    'span',
                    { key: index, className: 'pml-chip pml-mono' },
                    `${formatInterval(interval)} ×${countValue(interval.n)}`,
                  ),
                ),
              )
            : h('span', { className: 'pml-muted' }, '无样本'),
        ),
        h(
          'td',
          null,
          figures.length
            ? h(
                'div',
                { className: 'pml-chips' },
                figures.map((figure, index) =>
                  h('span', { key: index, className: 'pml-chip pml-mono' }, `${formatFigure(figure.text)} ×${countValue(figure.n)}`),
                ),
              )
            : h('span', { className: 'pml-muted' }, EMPTY),
        ),
        h(
          'td',
          null,
          motions.length
            ? h(
                'div',
                { className: 'pml-chips' },
                motions.map((motion, index) =>
                  h('span', { key: index, className: 'pml-chip' }, `${formatMotion(motion.kind)} ×${countValue(motion.n)}`),
                ),
              )
            : h('span', { className: 'pml-muted' }, EMPTY),
        ),
        h('td', null, insufficient ? h('span', { className: 'pml-badge pml-badge-warn' }, 'insufficient') : h('span', { className: 'pml-muted' }, EMPTY)),
      );
    }

    function CounterpointView({ form, setForm, state, formError, onSubmit }) {
      const data = state.data || {};
      const positions = safeArray(data.positions);
      const insufficient = safeArray(data.insufficient);
      const insufficientByIndex = new Map();
      for (const item of insufficient) insufficientByIndex.set(item.q_index, item);
      return h(
        'section',
        { className: 'pml-card pml-section', role: 'tabpanel', id: 'pml-panel-counterpoint', 'aria-labelledby': 'pml-tab-counterpoint', tabIndex: -1 },
        h('h3', { className: 'pml-h3' }, '对位统计'),
        h(
          'p',
          { className: 'pml-muted', style: { marginTop: 4 } },
          '逐位置汇总语料内实际出现的上方音程、数字与运动。无样本的位置原样列入 insufficient，不用“通常/一般”补全。',
        ),
        h(
          'form',
          { className: 'pml-form', onSubmit },
          h(
            'div',
            { className: 'pml-form-grid' },
            h(
              'div',
              { className: 'pml-field' },
              h('label', { htmlFor: 'pml-cp-bass' }, '低音序列（必填）'),
              h('input', {
                id: 'pml-cp-bass',
                className: 'pml-input pml-mono',
                type: 'text',
                value: form.bass,
                placeholder: '例如 G3 B3 C4 D4',
                autoComplete: 'off',
                spellCheck: false,
                required: true,
                onChange: (event) => setForm({ ...form, bass: event.target.value }),
              }),
            ),
            h(
              'div',
              { className: 'pml-field' },
              h('label', { htmlFor: 'pml-cp-upper' }, '上方音序列（可选）'),
              h('input', {
                id: 'pml-cp-upper',
                className: 'pml-input pml-mono',
                type: 'text',
                value: form.upper,
                placeholder: '例如 D4 F4 G4',
                autoComplete: 'off',
                spellCheck: false,
                onChange: (event) => setForm({ ...form, upper: event.target.value }),
              }),
            ),
          ),
          formError ? h('p', { role: 'alert', className: 'pml-error', style: { margin: 0 } }, formError) : null,
          h(
            'div',
            { className: 'pml-actions' },
            h(
              'button',
              { type: 'submit', className: 'pml-btn pml-btn-primary', disabled: state.phase === 'loading' },
              h(TableIcon),
              state.phase === 'loading' ? '统计中…' : '统计',
            ),
            h('span', { className: 'pml-faint' }, 'GET /counterpoint · 结果不推断语料外音关系'),
          ),
        ),
        state.phase === 'loading' ? h('p', { role: 'status', className: 'pml-muted' }, '对位统计中…') : null,
        state.phase === 'error'
          ? h('div', { role: 'alert', className: 'pml-error' }, `对位统计失败：${describeError(state.error)}`)
          : null,
        state.phase === 'ready'
          ? h(
              'div',
              { className: 'pml-subsection' },
              h(
                'p',
                { className: 'pml-muted', style: { margin: 0 } },
                `查询 ${countValue(data.n)} 个位置 · ${countValue(data.n_examples)} 个例子 · 例子：${safeArray(data.examples).map((item) => item.example_id).join(', ') || EMPTY}`,
              ),
              positions.length
                ? h(
                    'div',
                    { className: 'pml-table-wrap' },
                    h(
                      'table',
                      { className: 'pml-table' },
                      h('caption', null, '逐位置音程 / 数字 / 运动'),
                      h(
                        'thead',
                        null,
                        h(
                          'tr',
                          null,
                          ['位置', '低音', '上方音程（出现次数）', '数字（次数）', '运动（次数）', '状态'].map((label) =>
                            h('th', { key: label, scope: 'col' }, label),
                          ),
                        ),
                      ),
                      h(
                        'tbody',
                        null,
                        positions.map((position) =>
                          h(CounterpointPosition, {
                            key: position.q_index,
                            position,
                            insufficient: insufficientByIndex.has(position.q_index),
                          }),
                        ),
                      ),
                    ),
                  )
                : h('p', { className: 'pml-muted' }, '没有位置数据。'),
              insufficient.length
                ? h(
                    'div',
                    { className: 'pml-notice', role: 'status' },
                    h('strong', null, 'insufficient（原样显示，未补全）：'),
                    h(
                      'ul',
                      { style: { margin: '6px 0 0', paddingLeft: '20px' } },
                      insufficient.map((item, index) =>
                        h('li', { key: `${item.q_index}-${index}` }, `位置 ${formatOptional(item.q_index)}：${formatOptional(item.reason)}`),
                      ),
                    ),
                  )
                : null,
            )
          : null,
      );
    }

    function LocatorTable({ rows }) {
      return h(
        'div',
        { className: 'pml-table-wrap' },
        h(
          'table',
          { className: 'pml-table' },
          h('caption', null, '出处的 display 原文'),
          h(
            'thead',
            null,
            h(
              'tr',
              null,
              ['slug', '书页', 'PDF 页', '锚点', '解析状态', 'display（原文）'].map((label) =>
                h('th', { key: label, scope: 'col' }, label),
              ),
            ),
          ),
          h(
            'tbody',
            null,
            rows.map((locator, index) => {
              const state = locator.resolve_state;
              const stateClass = state === 'resolved' ? 'pml-badge pml-badge-ok' : 'pml-badge pml-badge-warn';
              return h(
                'tr',
                { key: locator.id || locator.locator_id || `loc-${index}` },
                h('td', { className: 'pml-mono' }, formatOptional(locator.slug)),
                h('td', { className: 'pml-mono' }, formatOptional(locator.book_page)),
                h('td', { className: 'pml-mono' }, formatOptional(locator.pdf_page)),
                h('td', null, formatOptional(locator.anchor_label)),
                h('td', null, h('span', { className: stateClass }, formatResolveState(state))),
                h('td', { className: 'pml-mono' }, locatorDisplay(locator)),
              );
            }),
          ),
        ),
      );
    }

    function LocatorsView({ state, onRetry }) {
      const rows = state.data ? safeArray(state.data.locators) : [];
      return h(
        'section',
        { className: 'pml-card pml-section', role: 'tabpanel', id: 'pml-panel-locators', 'aria-labelledby': 'pml-tab-locators', tabIndex: -1 },
        h(
          'div',
          { className: 'pml-card-head' },
          h('h3', { className: 'pml-h3' }, '出处管理'),
          state.data ? h('span', { className: 'pml-faint' }, `共 ${countValue(state.data.total)} 条 locator`) : null,
        ),
        h(
          'p',
          { className: 'pml-muted', style: { marginTop: 0 } },
          'display 字段逐字显示，不重新拼接引用语法；合成例不出现在此处，统一显示“' + SYNTHETIC_CITE + '”。',
        ),
        h(StatusLine, { state, what: '出处列表', onRetry }),
        state.data && rows.length === 0 ? h('p', { className: 'pml-muted' }, '暂无 locator。') : null,
        rows.length ? h(LocatorTable, { rows }) : null,
      );
    }

    const TABS = [
      { key: 'library', label: '谱例库' },
      { key: 'search', label: '低音检索' },
      { key: 'counterpoint', label: '对位统计' },
      { key: 'locators', label: '出处管理' },
    ];

    function TabList({ active, onChange }) {
      return h(
        'div',
        { className: 'pml-tabs', role: 'tablist', 'aria-label': '音乐语料库视图' },
        TABS.map((tab) =>
          h(
            'button',
            {
              key: tab.key,
              type: 'button',
              role: 'tab',
              id: `pml-tab-${tab.key}`,
              className: 'pml-tab',
              'aria-selected': active === tab.key ? 'true' : 'false',
              'aria-controls': `pml-panel-${tab.key}`,
              onClick: () => onChange(tab.key),
            },
            tab.label,
          ),
        ),
      );
    }

    function Panel() {
      const [refreshTick, setRefreshTick] = useState(0);
      const [activeTab, setActiveTab] = useState('library');
      const environmentMessage = apiBlockedReason(typeof window !== 'undefined' ? window.location : null);
      const initialFetchState = () =>
        environmentMessage
          ? { phase: 'blocked', data: null, error: null }
          : { phase: 'loading', data: null, error: null };
      const [health, setHealth] = useState(initialFetchState);
      const [examples, setExamples] = useState(initialFetchState);
      const [locators, setLocators] = useState(initialFetchState);
      const [selectedId, setSelectedId] = useState(null);
      const [detail, setDetail] = useState({ phase: 'idle', data: null, error: null });
      const [searchForm, setSearchForm] = useState({ bass: '', upper: '', maxHits: '5', includeSynthetic: true });
      const [searchError, setSearchError] = useState('');
      const [search, setSearch] = useState({ phase: 'idle', data: null, error: null });
      const [cpForm, setCpForm] = useState({ bass: '', upper: '' });
      const [cpError, setCpError] = useState('');
      const [counterpoint, setCounterpoint] = useState({ phase: 'idle', data: null, error: null });
      const searchController = useRef(null);
      const counterpointController = useRef(null);

      function refreshAll() {
        setRefreshTick((value) => value + 1);
      }

      useEffect(() => {
        const controller = new AbortController();
        let live = true;
        if (environmentMessage) {
          setHealth({ phase: 'blocked', data: null, error: null });
          return undefined;
        }
        setHealth({ phase: 'loading', data: null, error: null });
        fetchJson('/health', null, controller.signal)
          .then((data) => {
            if (live) setHealth({ phase: 'ready', data: data || {}, error: null });
          })
          .catch((error) => {
            if (live && !isAbortError(error)) setHealth({ phase: 'error', data: null, error });
          });
        return () => {
          live = false;
          controller.abort();
        };
      }, [refreshTick]);

      useEffect(() => {
        const controller = new AbortController();
        let live = true;
        if (environmentMessage) {
          setExamples({ phase: 'blocked', data: null, error: null });
          return undefined;
        }
        setExamples({ phase: 'loading', data: null, error: null });
        fetchJson('/examples', null, controller.signal)
          .then((data) => {
            if (live) setExamples({ phase: 'ready', data: data || {}, error: null });
          })
          .catch((error) => {
            if (live && !isAbortError(error)) setExamples({ phase: 'error', data: null, error });
          });
        return () => {
          live = false;
          controller.abort();
        };
      }, [refreshTick]);

      useEffect(() => {
        const controller = new AbortController();
        let live = true;
        if (environmentMessage) {
          setLocators({ phase: 'blocked', data: null, error: null });
          return undefined;
        }
        setLocators({ phase: 'loading', data: null, error: null });
        fetchJson('/locators', null, controller.signal)
          .then((data) => {
            if (live) setLocators({ phase: 'ready', data: data || {}, error: null });
          })
          .catch((error) => {
            if (live && !isAbortError(error)) setLocators({ phase: 'error', data: null, error });
          });
        return () => {
          live = false;
          controller.abort();
        };
      }, [refreshTick]);

      useEffect(() => {
        if (!selectedId || environmentMessage) {
          setDetail({ phase: 'idle', data: null, error: null });
          return undefined;
        }
        const controller = new AbortController();
        let live = true;
        setDetail({ phase: 'loading', data: null, error: null });
        fetchJson(`/example/${encodeURIComponent(selectedId)}`, { includeSlices: 'true' }, controller.signal)
          .then((data) => {
            if (live) setDetail({ phase: 'ready', data: data || {}, error: null });
          })
          .catch((error) => {
            if (live && !isAbortError(error)) setDetail({ phase: 'error', data: null, error });
          });
        return () => {
          live = false;
          controller.abort();
        };
      }, [selectedId, refreshTick]);

      useEffect(() => {
        return () => {
          if (searchController.current) searchController.current.abort();
          if (counterpointController.current) counterpointController.current.abort();
        };
      }, []);

      function selectExample(exampleId) {
        if (!exampleId) return;
        setSelectedId(exampleId);
        setActiveTab('library');
      }

      function submitSearch(event) {
        if (event) event.preventDefault();
        const bass = normalizePitchText(searchForm.bass);
        if (!bass) {
          setSearchError('请输入低音序列（bass 必填），如 C3 D3 E3。');
          return;
        }
        if (!isValidMaxHits(searchForm.maxHits)) {
          setSearchError('maxHits 必须是 1–20 的整数。');
          return;
        }

        let params;
        try {
          params = buildSearchParams({ ...searchForm, bass });
        } catch (error) {
          setSearchError(describeError(error));
          return;
        }

        setSearchError('');
        if (searchController.current) searchController.current.abort();
        const controller = new AbortController();
        searchController.current = controller;
        setSearch({ phase: 'loading', data: null, error: null });
        fetchJson('/search', params, controller.signal)
          .then((data) => {
            if (searchController.current === controller) setSearch({ phase: 'ready', data: data || {}, error: null });
          })
          .catch((error) => {
            if (!isAbortError(error) && searchController.current === controller) {
              setSearch({ phase: 'error', data: null, error });
            }
          });
      }

      function submitCounterpoint(event) {
        if (event) event.preventDefault();
        const bass = normalizePitchText(cpForm.bass);
        if (!bass) {
          setCpError('请输入低音序列（bass 必填），如 G3 B3 C4 D4。');
          return;
        }

        let params;
        try {
          params = buildCounterpointParams({ ...cpForm, bass });
        } catch (error) {
          setCpError(describeError(error));
          return;
        }

        setCpError('');
        if (counterpointController.current) counterpointController.current.abort();
        const controller = new AbortController();
        counterpointController.current = controller;
        setCounterpoint({ phase: 'loading', data: null, error: null });
        fetchJson('/counterpoint', params, controller.signal)
          .then((data) => {
            if (counterpointController.current === controller) {
              setCounterpoint({ phase: 'ready', data: data || {}, error: null });
            }
          })
          .catch((error) => {
            if (!isAbortError(error) && counterpointController.current === controller) {
              setCounterpoint({ phase: 'error', data: null, error });
            }
          });
      }

      const busy = health.phase === 'loading' || examples.phase === 'loading' || locators.phase === 'loading';

      return h(
        'div',
        { className: 'pml-root' },
        h(ThemeStyle),
        h(Header, { onRefresh: refreshAll, busy, disabled: Boolean(environmentMessage) }),
        h(HealthSection, { state: health, onRefresh: refreshAll }),
        h(CorpusNotes, { health: health.data, onRefresh: refreshAll, environmentMessage }),
        h(TabList, { active: activeTab, onChange: setActiveTab }),
        activeTab === 'library'
          ? h(LibraryView, {
              examples,
              selectedId,
              detail,
              onSelect: selectExample,
              onRetry: refreshAll,
            })
          : null,
        activeTab === 'search'
          ? h(SearchView, {
              form: searchForm,
              setForm: setSearchForm,
              state: search,
              formError: searchError,
              onSubmit: submitSearch,
              onOpen: selectExample,
            })
          : null,
        activeTab === 'counterpoint'
          ? h(CounterpointView, {
              form: cpForm,
              setForm: setCpForm,
              state: counterpoint,
              formError: cpError,
              onSubmit: submitCounterpoint,
            })
          : null,
        activeTab === 'locators'
          ? h(LocatorsView, { state: locators, onRetry: refreshAll })
          : null,
      );
    }

    // ---------------------------------------------------------------- registration

    function apply(ctx) {
      return ctx.effect(() => {
        const disposers = [];
        disposers.push(
          ctx.slots.inject('main', () =>
            ctx.slots.register({ name: 'main', key: 'music-corpus' }, Panel),
          ),
        );
        disposers.push(
          ctx.slots.inject('sidebar.panellist', () =>
            ctx.slots.register(
              {
                name: 'sidebar.panellist',
                id: 'music-corpus',
                order: 40,
                label: () => '音乐语料库',
              },
              MusicCorpusIcon,
            ),
          ),
        );
        return () => {
          for (let index = disposers.length - 1; index >= 0; index -= 1) {
            const dispose = disposers[index];
            if (typeof dispose === 'function') dispose();
          }
        };
      });
    }

    const internals = {
      apiUrl,
      apiBlockedReason,
      isLoopbackHostname,
      interpretResponse,
      describeError,
      fetchJson,
      buildSearchParams,
      buildCounterpointParams,
      normalizePitchText,
      isValidMaxHits,
      healthCards,
      corpusSizeNotice,
      formatFigure,
      formatFigureKind,
      formatInterval,
      formatPrevInterval,
      formatCitation,
      locatorDisplay,
      formatResolveState,
      formatMotion,
      formatConsonance,
      formatDissonance,
      exampleTitle,
      exampleMeta,
      flattenSlices,
      alignmentText,
      isAbortError,
    };

    createMusicCorpusClient.__internals = internals;
    return { inject: ['slots'], apply };
  },
});
