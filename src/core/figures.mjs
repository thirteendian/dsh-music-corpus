/**
 * figures.mjs — figured-bass tri-state + attachment (CONTRACT v0.2 §4.3 / INV1).
 *
 * Six figure kinds: absent | placeholder | single | accidental | compound |
 * extended.  INV1 is maintained by construction:
 *   figure IS NULL  ⟺ figure_kind 'absent'  (no <figured-bass> element)
 *   figure == ''    ⟺ figure_kind 'placeholder' (empty <figure/> element)
 * `figure` never defaults to "5/3".
 */

const EPSILON = 1e-6;
const ACCIDENTAL_RE = /[#♯b♭♮]/;

function figureError(message, detail) {
  const err = new Error(`E_FIGURE: ${message}`);
  err.code = 'E_FIGURE';
  if (detail !== undefined) err.detail = detail;
  return err;
}

function warning(code, message, extra = {}) {
  return { code, message, ...extra };
}

/** Normalise a raw figure text; null/undefined means "no text". */
function figureTextOf(text) {
  if (text === null || text === undefined) return '';
  return String(text).trim();
}

/** True when text contains a slash-separated compound figure (e.g. 6/4). */
function isCompoundText(text) {
  return text.includes('/');
}

/**
 * classifyFigure({ text, hasFigureElement, hasExtend })
 * → { figure, figure_kind, figure_extended }.
 */
export function classifyFigure({ text = null, hasFigureElement = false, hasExtend = false } = {}) {
  const extend = Boolean(hasExtend);
  if (!hasFigureElement) {
    // INV1: no element → figure MUST be null (never '' / never 5/3).
    return { figure: null, figure_kind: 'absent', figure_extended: false };
  }

  const value = figureTextOf(text);
  if (value.length === 0) {
    // INV1: empty <figure/> → '' + placeholder; an extend flag cannot turn a
    // placeholder into a numbered figure.
    return { figure: '', figure_kind: 'placeholder', figure_extended: extend };
  }

  let figureKind;
  if (extend) figureKind = 'extended';
  else if (isCompoundText(value)) figureKind = 'compound';
  else if (ACCIDENTAL_RE.test(value)) figureKind = 'accidental';
  else figureKind = 'single';

  return { figure: value, figure_kind: figureKind, figure_extended: extend };
}

/**
 * parseFigureText('4')  → { base:'4',  prefix:null, suffix:null, accidental:null }
 * parseFigureText('#6') → { base:'6',  prefix:'#',  suffix:null, accidental:'#' }
 * parseFigureText('6/4') is a compound figure; the whole text is kept as base.
 */
export function parseFigureText(text) {
  const value = figureTextOf(text);
  if (value.length === 0) {
    return { base: '', prefix: null, suffix: null, accidental: null };
  }
  if (isCompoundText(value)) {
    return { base: value, prefix: null, suffix: null, accidental: null };
  }

  const match = /^([#♯b♭♮]*)([0-9]+)([#♯b♭♮]*)$/.exec(value);
  if (!match) {
    // Unknown notation: keep the text intact rather than guessing a split.
    return { base: value, prefix: null, suffix: null, accidental: null };
  }

  const prefix = match[1] || null;
  const suffix = match[3] || null;
  return {
    base: match[2],
    prefix,
    suffix,
    accidental: prefix || suffix,
  };
}

function normaliseEvent(event, index) {
  if (!event || typeof event !== 'object') {
    throw figureError(`bassEvents[${index}] must be an object`, { index });
  }
  const onset = Number(event.onset_q);
  const duration = Number(event.dur_q);
  if (!Number.isFinite(onset) || !Number.isFinite(duration) || duration < 0) {
    throw figureError(
      `bassEvents[${index}] needs numeric onset_q and non-negative dur_q`,
      { index, onset_q: event.onset_q, dur_q: event.dur_q },
    );
  }

  const clone = { ...event };
  clone.onset_q = onset;
  clone.dur_q = duration;
  if (clone.figure === undefined) clone.figure = null;
  if (clone.figures_within === undefined) clone.figures_within = [];
  else if (!Array.isArray(clone.figures_within)) {
    throw figureError(`bassEvents[${index}].figures_within must be an array`, { index });
  } else {
    clone.figures_within = clone.figures_within.map((entry) => ({ ...entry }));
  }
  if (clone.figure_kind === undefined) {
    clone.figure_kind = classifyFigure({
      text: clone.figure,
      hasFigureElement: clone.figure !== null,
      hasExtend: Boolean(clone.figure_extended),
    }).figure_kind;
  }
  if (clone.figure_extended === undefined) clone.figure_extended = false;
  return clone;
}

function findPrimaryEvent(events, onset) {
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i];
    const start = event.onset_q;
    const end = start + event.dur_q;
    if (onset >= start - EPSILON && onset < end - EPSILON) return i;
    // Zero-duration event: only an exact onset hit counts.
    if (event.dur_q === 0 && Math.abs(onset - start) <= EPSILON) return i;
  }
  return -1;
}

function combineFigureText(existing, incoming) {
  if (existing === null || existing === undefined || existing === '') return incoming;
  if (incoming === '') return existing;
  const figures = [...existing.split('/'), ...incoming.split('/')]
    .filter((figure, index, all) => figure !== '' && all.indexOf(figure) === index)
    .sort((a, b) => {
      const numberA = Number.parseInt(a.replace(/^[#♯b♭♮]+/, ''), 10);
      const numberB = Number.parseInt(b.replace(/^[#♯b♭♮]+/, ''), 10);
      if (Number.isNaN(numberA) && Number.isNaN(numberB)) return a < b ? -1 : 1;
      if (Number.isNaN(numberA)) return 1;
      if (Number.isNaN(numberB)) return -1;
      return numberB - numberA;
    });
  return figures.join('/');
}

function applyOnsetFigure(event, text, hasExtend) {
  const combined = combineFigureText(event.figure, text);
  const classified = classifyFigure({
    text: combined,
    hasFigureElement: true,
    hasExtend,
  });
  event.figure = classified.figure;
  event.figure_kind = classified.figure_kind;
  event.figure_extended = event.figure_extended || classified.figure_extended;
}

/**
 * attachFigures(bassEvents, figureTimeline, opts)
 *
 * figureTimeline entries: { onset_q, dur_q, text, hasExtend, elementIndex }.
 * Figures are attached by time overlap.  A figure at an event onset sets the
 * event figure; a figure inside an event (offset > 0) goes to figures_within
 * and never splits the event.  An <extend/> additionally marks every later
 * overlapping event with figure_extended=true (the number is not duplicated).
 *
 * Returns { events, warnings }; warnings carry a `code` plus context and may
 * be 'figure_unattached' or 'figure_overlap'.  Inputs are never mutated.
 */
export function attachFigures(bassEvents, figureTimeline, opts = {}) {
  if (!Array.isArray(bassEvents)) {
    throw figureError('bassEvents must be an array');
  }
  if (!Array.isArray(figureTimeline)) {
    throw figureError('figureTimeline must be an array');
  }
  void opts;

  const events = bassEvents.map(normaliseEvent);
  const warnings = [];

  const timeline = figureTimeline
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => {
      const onsetA = Number(a.entry && a.entry.onset_q);
      const onsetB = Number(b.entry && b.entry.onset_q);
      if (onsetA !== onsetB) return onsetA - onsetB;
      const elementA = Number.isFinite(a.entry && a.entry.elementIndex)
        ? a.entry.elementIndex
        : a.index;
      const elementB = Number.isFinite(b.entry && b.entry.elementIndex)
        ? b.entry.elementIndex
        : b.index;
      return elementA - elementB;
    });

  for (const { entry, index } of timeline) {
    if (!entry || typeof entry !== 'object') {
      throw figureError(`figureTimeline[${index}] must be an object`, { index });
    }
    const onset = Number(entry.onset_q);
    const duration = entry.dur_q === undefined ? 0 : Number(entry.dur_q);
    if (!Number.isFinite(onset) || !Number.isFinite(duration) || duration < 0) {
      throw figureError(
        `figureTimeline[${index}] needs numeric onset_q and non-negative dur_q`,
        { index },
      );
    }

    const hasExtend = Boolean(entry.hasExtend);
    const text = figureTextOf(entry.text);
    const primaryIndex = findPrimaryEvent(events, onset);

    if (primaryIndex === -1) {
      warnings.push(warning('figure_unattached', 'figure does not overlap any bass_event', {
        elementIndex: entry.elementIndex === undefined ? index : entry.elementIndex,
        onset_q: onset,
        text,
      }));
      continue;
    }

    const primary = events[primaryIndex];
    const offset = onset - primary.onset_q;
    const atOnset = Math.abs(offset) <= EPSILON;

    if (atOnset) {
      applyOnsetFigure(primary, text, hasExtend);
    } else {
      primary.figures_within.push({ offset_q: offset, text });
      if (hasExtend) primary.figure_extended = true;
    }

    const figureEnd = onset + duration;

    if (hasExtend) {
      // <extend/> marks the following overlapping events; it must not repeat
      // the number text on them.
      for (let i = primaryIndex; i < events.length; i += 1) {
        const event = events[i];
        if (i === primaryIndex) {
          event.figure_extended = true;
          continue;
        }
        if (event.onset_q < figureEnd - EPSILON) {
          event.figure_extended = true;
        } else {
          break;
        }
      }
      continue;
    }

    let overlapCount = 0;
    for (const event of events) {
      const start = event.onset_q;
      const end = start + event.dur_q;
      if (onset < end - EPSILON && figureEnd > start + EPSILON) overlapCount += 1;
    }
    if (overlapCount > 1) {
      warnings.push(warning('figure_overlap', 'figure overlaps more than one bass_event', {
        elementIndex: entry.elementIndex === undefined ? index : entry.elementIndex,
        onset_q: onset,
        dur_q: duration,
        text,
      }));
    }
  }

  return { events, warnings };
}
