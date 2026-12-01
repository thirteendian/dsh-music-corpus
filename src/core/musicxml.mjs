// MusicXML (score-partwise) subset parser.
//
// CONTRACT v0.2 §4.5.  Uses fast-xml-parser (the only runtime dependency);
// never assumes DOMParser and never tokenizes XML by hand.
//
// Supported musical content: divisions / backup / forward / chord / tie /
// grace / rest, multiple parts, staves and voices, <attributes> (divisions,
// key, time, clef, staves) and <figured-bass>.
// Every unknown *musical* element/attribute fails closed with
// E_MUSICXML_UNSUPPORTED. Standard metadata containers (work, identification,
// defaults, credit, part-list, print, barline, sound, direction) are
// explicitly whitelisted and ignored, because they carry no pitch/timing
// information used by this parser.

import { XMLParser } from 'fast-xml-parser';
import { parsePitch } from './pitch.mjs';

const E_UNSUPPORTED = 'E_MUSICXML_UNSUPPORTED';

function unsupported(element, where, detail) {
  const message = `E_MUSICXML_UNSUPPORTED: <${element}> is not supported (${detail || 'unknown'})`;
  const err = new Error(message);
  err.code = E_UNSUPPORTED;
  err.element = element;
  err.where = where;
  return err;
}

function fail(element, where, detail) {
  throw unsupported(element, where, detail);
}

const XML_OPTIONS = {
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  ignoreDeclaration: true,
  ignorePiTags: true,
  allowBooleanAttributes: true,
};

const parser = new XMLParser(XML_OPTIONS);

// fast-xml-parser groups sibling elements with the same tag into arrays and
// keeps only the position of the *first* occurrence. Measure children such as
// <note>/<backup>/<figured-bass> must be consumed in document order, so a
// second preserveOrder parse supplies the per-measure tag sequence; the
// grouped tree still supplies the parsed values.
const orderedParser = new XMLParser({ ...XML_OPTIONS, preserveOrder: true });

function nodeTag(node) {
  if (!node || typeof node !== 'object') return null;
  return Object.keys(node).find((key) => key !== ':@') || null;
}

function nodeChildren(node) {
  const tag = nodeTag(node);
  if (!tag) return [];
  const children = node[tag];
  return Array.isArray(children) ? children : [];
}

function measureTagOrder(xmlText) {
  const ordered = orderedParser.parse(xmlText);
  const root = (Array.isArray(ordered) ? ordered : [])
    .find((node) => nodeTag(node) === 'score-partwise');
  if (!root) return [];
  return nodeChildren(root)
    .filter((node) => nodeTag(node) === 'part')
    .map((partNode) => nodeChildren(partNode)
      .filter((node) => nodeTag(node) === 'measure')
      .map((measureNode) => nodeChildren(measureNode)
        .map(nodeTag)
        .filter((tag) => tag && tag !== '#text')));
}

const asArray = (value) => {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
};

const isObject = (value) => value !== null && typeof value === 'object';

const textOf = (value) => {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') return value;
  if (isObject(value) && typeof value['#text'] === 'string') return value['#text'];
  return null;
};

const toNumber = (value, element, where) => {
  const text = textOf(value);
  const num = text === null || text === '' ? NaN : Number(text);
  if (!Number.isFinite(num)) fail(element, where, `invalid numeric value "${text}"`);
  return num;
};

const LETTERS = 'CDEFGAB';
const STEP_SET = new Set(LETTERS.split(''));

// Attributes that are pure engraving/layout metadata. They never change the
// musical meaning we extract, so they are accepted everywhere.
const FORMATTING_ATTRS = new Set([
  'default-x', 'default-y', 'relative-x', 'relative-y',
  'font-family', 'font-size', 'font-style', 'font-weight', 'color',
  'halign', 'valign', 'placement', 'justify', 'letter-spacing',
  'line-height', 'text-decoration', 'text-rotation', 'underline',
  'overline', 'enclosure', 'rotation', 'width', 'height', 'id',
  'print-object', 'print-dot', 'print-spacing', 'print-lyric',
  'print-frame', 'print-new-system', 'print-new-page', 'new-page',
  'blank-page', 'page-number', 'x-position', 'y-position', 'name',
  'top-system-distance', 'system-distance', 'top-margin', 'left-margin',
  'right-margin', 'bottom-margin', 'header', 'footer',
]);

const ALLOWED_SCORE_TAGS = new Set([
  'work', 'movement-number', 'movement-title', 'identification',
  'defaults', 'credit', 'part-list', 'part',
]);

// Musical notation that carries no pitch/onset/duration/figure semantics for
// this parser. Explicitly ignored rather than treated as unknown.
const IGNORED_MEASURE_TAGS = new Set([
  'barline', 'print', 'sound', 'direction', 'grouping', 'link', 'bookmark',
]);

const ALLOWED_MEASURE_TAGS = new Set([
  'note', 'backup', 'forward', 'attributes', 'figured-bass', ...IGNORED_MEASURE_TAGS,
]);

const ALLOWED_NOTE_TAGS = new Set([
  'chord', 'pitch', 'rest', 'duration', 'tie', 'instrument', 'footnote',
  'level', 'voice', 'type', 'dot', 'accidental', 'stem', 'staff', 'beam',
  'notations', 'lyric', 'play', 'grace', 'cue', 'time-modification',
]);

const ALLOWED_ATTRIBUTES_TAGS = new Set(['divisions', 'key', 'time', 'clef', 'staves']);
const ALLOWED_KEY_TAGS = new Set(['fifths', 'mode']);
const ALLOWED_TIME_TAGS = new Set(['beats', 'beat-type']);
const ALLOWED_CLEF_TAGS = new Set(['sign', 'line']);
const ALLOWED_FIGURED_BASS_TAGS = new Set(['figure', 'duration', 'extend']);
const ALLOWED_FIGURE_TAGS = new Set(['prefix', 'figure-number', 'suffix']);
const ALLOWED_REST_TAGS = new Set(['display-step', 'display-octave']);
const ALLOWED_PITCH_TAGS = new Set(['step', 'alter', 'octave']);
const ALLOWED_BACKUP_FORWARD_TAGS = new Set(['duration']);

const ALLOWED_MEASURE_ATTRS = new Set([
  'number', 'implicit', 'non-controlling', 'text', 'style',
]);
const ALLOWED_NOTE_ATTRS = new Set([
  'dynamics', 'end-dynamics', 'attack', 'release', 'time-only', 'pizzicato',
]);
const ALLOWED_CLEF_ATTRS = new Set([
  'number', 'additional', 'after-barline', 'size', 'print-object',
]);
const ALLOWED_TIE_ATTRS = new Set(['type', 'number', 'time-only', 'line-type', 'dash-length']);
const ALLOWED_GRACE_ATTRS = new Set([
  'slash', 'steal-time-previous', 'steal-time-following', 'make-time',
]);
const ALLOWED_FIGURED_BASS_ATTRS = new Set(['parenthesized', 'bracket']);
const ALLOWED_KEY_ATTRS = new Set(['number']);
const ALLOWED_TIME_ATTRS = new Set(['number', 'symbol']);

function checkElementAttributes(node, element, where, allowed) {
  if (!isObject(node)) return;
  for (const key of Object.keys(node)) {
    if (!key.startsWith('@_')) continue;
    const name = key.slice(2);
    if (allowed.has(name) || FORMATTING_ATTRS.has(name)) continue;
    fail(element, where, `unsupported attribute "${name}"`);
  }
}

function checkChildren(node, element, where, allowed, ignored = null) {
  if (!isObject(node)) return;
  for (const key of Object.keys(node)) {
    if (key.startsWith('@_') || key === '#text') continue;
    if (allowed.has(key)) continue;
    if (ignored && ignored.has(key)) continue;
    fail(element, where, `unsupported child element <${key}>`);
  }
}

function clefLabel(clefNode, where) {
  const sign = textOf(clefNode?.sign);
  const line = textOf(clefNode?.line);
  const label = sign && line ? `${sign}${line}` : null;
  if (!['G2', 'F4', 'C3', 'C4'].includes(label)) {
    fail('clef', where, `unsupported clef ${sign || '?'}${line || '?'}`);
  }
  return label;
}

function pitchFromNode(node, where) {
  checkChildren(node, 'pitch', where, ALLOWED_PITCH_TAGS);
  const step = textOf(node.step);
  if (!STEP_SET.has(step)) fail('pitch', where, `invalid step "${step}"`);
  const alterText = textOf(node.alter);
  const alter = alterText === null || alterText === '' ? 0 : Number(alterText);
  if (!Number.isInteger(alter) || alter < -2 || alter > 2) {
    fail('pitch', where, `unsupported alter "${alterText}"`);
  }
  const octaveText = textOf(node.octave);
  const octave = Number(octaveText);
  if (!Number.isInteger(octave) || octave < 0 || octave > 9) {
    fail('pitch', where, `unsupported octave "${octaveText}"`);
  }
  const accidental = alter === 2 ? '##' : alter === 1 ? '#' : alter === -1 ? 'b' : alter === -2 ? 'bb' : '';
  return parsePitch(`${step}${accidental}${octave}`);
}

function tieTypes(noteNode) {
  let tieStart = false;
  let tieStop = false;
  for (const tie of asArray(noteNode.tie)) {
    if (tie !== undefined && tie !== null && typeof tie === 'object') {
      checkElementAttributes(tie, 'tie', 'note/tie', ALLOWED_TIE_ATTRS);
    }
    const type = isObject(tie) ? tie['@_type'] : undefined;
    if (type === 'start') tieStart = true;
    else if (type === 'stop') tieStop = true;
    else if (type === 'continue') { tieStart = true; tieStop = true; }
    else fail('tie', 'note/tie', `unsupported tie type "${type}"`);
  }
  for (const notations of asArray(noteNode.notations)) {
    if (!isObject(notations)) continue;
    for (const tied of asArray(notations.tied)) {
      if (tied !== undefined && tied !== null && typeof tied === 'object') {
        checkElementAttributes(tied, 'tied', 'note/notations/tied', ALLOWED_TIE_ATTRS);
      }
      const type = isObject(tied) ? tied['@_type'] : undefined;
      if (type === 'start') tieStart = true;
      else if (type === 'stop') tieStop = true;
      else if (type === 'continue') { tieStart = true; tieStop = true; }
      else fail('tied', 'note/notations/tied', `unsupported tied type "${type}"`);
    }
  }
  return { tieStart, tieStop };
}

function buildVoiceId(partIndex, staff, voice) {
  return `P${partIndex}.S${staff}.V${voice}`;
}

function newPartState(partIndex, name, where) {
  return {
    partIndex,
    name: name || null,
    nStaves: 1,
    measures: [],
    measureStartQ: 0,
    divisions: null,
    initialDivisions: null,
    beatsPerBar: null,
    beatType: null,
    clefs: new Map(), // staff -> [{ onsetQ, clef }]
    maxStaff: 1,
    where,
    noteCount: 0,
  };
}

function normalizeDivisions(part, where) {
  if (part.divisions === null) {
    fail('divisions', where, 'missing <divisions> before a timed element');
  }
  return part.divisions;
}

function currentClef(part, staff, onsetQ) {
  const timeline = part.clefs.get(staff);
  if (!timeline || timeline.length === 0) return 'F4';
  let label = 'F4';
  for (const entry of timeline) {
    if (entry.onsetQ <= onsetQ) label = entry.clef;
    else break;
  }
  return label;
}

function recordClef(part, onsetQ, clefNode, where) {
  const label = clefLabel(clefNode, where);
  const staffText = clefNode['@_number'];
  const staff = staffText === undefined ? 1 : Number(staffText);
  if (!Number.isInteger(staff) || staff < 1) fail('clef', where, `invalid staff "${staffText}"`);
  part.maxStaff = Math.max(part.maxStaff, staff);
  const timeline = part.clefs.get(staff) || [];
  // Replace an existing entry at the same onset (a later <attributes> wins),
  // otherwise append; the timeline is built in document order and onsets are
  // monotonic within the subset we accept.
  const last = timeline[timeline.length - 1];
  if (last && last.onsetQ === onsetQ) last.clef = label;
  else timeline.push({ onsetQ, clef: label });
  part.clefs.set(staff, timeline);
}

function applyAttributes(part, attrNode, onsetQ, state, where) {
  checkChildren(attrNode, 'attributes', where, ALLOWED_ATTRIBUTES_TAGS);
  if (attrNode.divisions !== undefined) {
    const divisions = toNumber(attrNode.divisions, 'divisions', where);
    if (!Number.isInteger(divisions) || divisions <= 0) {
      fail('divisions', where, `invalid divisions "${textOf(attrNode.divisions)}"`);
    }
    part.divisions = divisions;
    if (part.initialDivisions === null) part.initialDivisions = divisions;
    if (state.divisions === null) state.divisions = divisions;
    else if (state.divisions !== divisions) state.divisionsChanged = true;
  }
  for (const keyNode of asArray(attrNode.key)) {
    if (!isObject(keyNode)) fail('key', where, 'empty <key>');
    checkChildren(keyNode, 'key', where, ALLOWED_KEY_TAGS);
    checkElementAttributes(keyNode, 'key', where, ALLOWED_KEY_ATTRS);
    const fifths = toNumber(keyNode.fifths, 'key/fifths', where);
    if (!Number.isInteger(fifths) || fifths < -7 || fifths > 7) {
      fail('key', where, `unsupported fifths "${textOf(keyNode.fifths)}"`);
    }
    const modeText = textOf(keyNode.mode);
    const mode = modeText === null || modeText === '' ? null : modeText;
    if (mode !== null && mode !== 'major' && mode !== 'minor') {
      fail('key', where, `unsupported mode "${mode}"`);
    }
    if (state.keyFifths === null) {
      state.keyFifths = fifths;
      state.keyMode = mode;
    } else if (state.keyFifths !== fifths || state.keyMode !== mode) {
      fail('key', where, 'key change is not supported');
    }
  }
  for (const timeNode of asArray(attrNode.time)) {
    if (!isObject(timeNode)) fail('time', where, 'empty <time>');
    checkChildren(timeNode, 'time', where, ALLOWED_TIME_TAGS);
    checkElementAttributes(timeNode, 'time', where, ALLOWED_TIME_ATTRS);
    const beatsList = asArray(timeNode.beats);
    const beatTypes = asArray(timeNode['beat-type']);
    if (beatsList.length !== 1 || beatTypes.length !== 1) {
      fail('time', where, 'composite time signatures are not supported');
    }
    const beats = toNumber(beatsList[0], 'time/beats', where);
    const beatType = toNumber(beatTypes[0], 'time/beat-type', where);
    if (!Number.isInteger(beats) || beats <= 0 || !Number.isInteger(beatType) || beatType <= 0) {
      fail('time', where, 'invalid time signature');
    }
    if (state.beatsPerBar === null) {
      state.beatsPerBar = beats;
      state.beatType = beatType;
    } else if (state.beatsPerBar !== beats || state.beatType !== beatType) {
      fail('time', where, 'time signature change is not supported');
    }
  }
  for (const clefNode of asArray(attrNode.clef)) {
    if (!isObject(clefNode)) fail('clef', where, 'empty <clef>');
    checkChildren(clefNode, 'clef', where, ALLOWED_CLEF_TAGS);
    checkElementAttributes(clefNode, 'clef', where, ALLOWED_CLEF_ATTRS);
    recordClef(part, onsetQ, clefNode, where);
  }
  if (attrNode.staves !== undefined) {
    const staves = toNumber(attrNode.staves, 'staves', where);
    if (!Number.isInteger(staves) || staves < 1) fail('staves', where, 'invalid <staves>');
    part.nStaves = staves;
  }
}

function parseNote(noteNode, part, state, measureIdx, measureStartQ, cursorQ, lastOnsetQ, where) {
  checkChildren(noteNode, 'note', where, ALLOWED_NOTE_TAGS);
  checkElementAttributes(noteNode, 'note', where, ALLOWED_NOTE_ATTRS);

  const isGrace = noteNode.grace !== undefined;
  if (isGrace) {
    const graceNode = noteNode.grace;
    if (isObject(graceNode)) {
      checkElementAttributes(graceNode, 'grace', where, ALLOWED_GRACE_ATTRS);
      for (const key of Object.keys(graceNode)) {
        if (!key.startsWith('@_') && key !== '#text') fail('grace', where, `unsupported child <${key}>`);
      }
    }
  }

  const isChordMember = noteNode.chord !== undefined;
  const isRest = noteNode.rest !== undefined;
  if (isRest && isChordMember) fail('chord', where, 'rest cannot be a chord member');

  const onsetQ = isChordMember ? lastOnsetQ : measureStartQ + cursorQ;
  if (isChordMember && lastOnsetQ === null) {
    fail('chord', where, '<chord/> without a preceding note');
  }

  let durQ = 0;
  if (!isGrace) {
    if (noteNode.duration === undefined) fail('duration', where, 'note is missing <duration>');
    const divisions = normalizeDivisions(part, where);
    durQ = toNumber(noteNode.duration, 'duration', where) / divisions;
    if (!Number.isFinite(durQ) || durQ < 0) fail('duration', where, 'invalid note duration');
  }

  const staffText = textOf(noteNode.staff);
  const staff = staffText === null || staffText === '' ? 1 : Number(staffText);
  if (!Number.isInteger(staff) || staff < 1) fail('staff', where, `invalid staff "${staffText}"`);
  part.maxStaff = Math.max(part.maxStaff, staff);

  const voiceText = textOf(noteNode.voice);
  const voice = voiceText === null || voiceText === '' ? '1' : voiceText;
  if (!/^[A-Za-z0-9_.-]+$/.test(voice)) fail('voice', where, `invalid voice id "${voice}"`);

  const voiceId = buildVoiceId(part.partIndex, staff, voice);
  const clef = currentClef(part, staff, onsetQ);
  const { tieStart, tieStop } = tieTypes(noteNode);

  let pitch = null;
  if (!isRest) {
    if (noteNode.pitch === undefined) fail('pitch', where, 'pitched note is missing <pitch>');
    if (!isObject(noteNode.pitch)) fail('pitch', where, 'empty <pitch>');
    pitch = pitchFromNode(noteNode.pitch, where);
  } else {
    const restNode = noteNode.rest;
    if (isObject(restNode)) {
      checkChildren(restNode, 'rest', where, ALLOWED_REST_TAGS);
    }
  }

  // `cue` and `time-modification` change the sounding/timing semantics; we do
  // not implement tuplets, so they fail closed instead of being misread.
  if (noteNode['time-modification'] !== undefined) {
    fail('time-modification', where, 'tuplets are not supported');
  }
  if (noteNode.cue !== undefined) {
    fail('cue', where, 'cue notes are not supported');
  }

  const noteId = `n${part.partIndex}.${part.noteCount}`;
  part.noteCount += 1;
  return {
    noteId,
    partIndex: part.partIndex,
    staff,
    voiceId,
    measureIdx,
    onsetQ,
    durQ,
    pitch,
    tieStart,
    tieStop,
    grace: isGrace,
    isRest,
    isChordMember,
    clef,
  };
}

function parseFiguredBass(node, state, onsetQ, measureStartQ, measureEndQ, where) {
  checkChildren(node, 'figured-bass', where, ALLOWED_FIGURED_BASS_TAGS);
  checkElementAttributes(node, 'figured-bass', where, ALLOWED_FIGURED_BASS_ATTRS);
  const figureNodes = asArray(node.figure);
  if (figureNodes.length === 0) fail('figured-bass', where, 'missing <figure>');

  const texts = [];
  let hasFigureElement = false;
  for (const figureNode of figureNodes) {
    hasFigureElement = true;
    if (figureNode === undefined || figureNode === null || typeof figureNode !== 'object') {
      // <figure/> placeholder
      texts.push('');
      continue;
    }
    checkChildren(figureNode, 'figure', where, ALLOWED_FIGURE_TAGS);
    const prefix = textOf(figureNode.prefix) || '';
    const number = textOf(figureNode['figure-number']) || '';
    const suffix = textOf(figureNode.suffix) || '';
    texts.push(`${prefix}${number}${suffix}`);
  }
  const text = texts.join('/');

  let durQ;
  if (node.duration !== undefined) {
    const divisions = normalizeDivisions(state.part, where);
    durQ = toNumber(node.duration, 'figured-bass/duration', where) / divisions;
    if (!Number.isFinite(durQ) || durQ < 0) fail('figured-bass', where, 'invalid duration');
  } else {
    // A missing figure duration is conventionally "until the next figure or
    // the end of the measure"; make that explicit rather than guess a value.
    durQ = Math.max(0, measureEndQ - (onsetQ - measureStartQ));
    state.warnings.push({
      code: 'figure_duration_defaulted',
      message: 'figured-bass without <duration>; using remainder of measure',
      where,
    });
  }

  const hasExtend = node.extend !== undefined;
  return {
    onsetQ,
    durQ,
    text,
    hasFigureElement,
    hasExtend,
    where,
  };
}

function parseMeasure(measureNode, part, state, measureIdx, measureNo, where, orderTags) {
  checkChildren(measureNode, 'measure', where, ALLOWED_MEASURE_TAGS);
  checkElementAttributes(measureNode, 'measure', where, ALLOWED_MEASURE_ATTRS);

  const measureStartQ = part.measureStartQ;
  let cursorQ = 0;
  let maxEndQ = 0;
  let lastOnsetQ = null;
  const measureFigures = [];
  const measureNotes = [];

  // Consume children in their document order. Without this, fast-xml-parser's
  // grouped arrays would run every <note> before every <backup>.
  const tagCursor = new Map();
  const tags = Array.isArray(orderTags) && orderTags.length > 0
    ? orderTags
    : Object.keys(measureNode).filter((key) => !key.startsWith('@_') && key !== '#text');
  for (const tag of tags) {
    if (tag.startsWith('@_') || tag === '#text') continue;
    if (IGNORED_MEASURE_TAGS.has(tag)) continue;
    const grouped = measureNode[tag];
    const occurrence = tagCursor.get(tag) || 0;
    tagCursor.set(tag, occurrence + 1);
    const rawValue = Array.isArray(grouped)
      ? grouped[occurrence]
      : (occurrence === 0 ? grouped : undefined);
    if (rawValue === undefined) continue;

    if (tag === 'note') {
      for (const noteNode of asArray(rawValue)) {
        if (!isObject(noteNode)) fail('note', where, 'empty <note>');
        const note = parseNote(
          noteNode, part, { ...state, part }, measureIdx, measureStartQ, cursorQ, lastOnsetQ, where,
        );
        measureNotes.push(note);
        if (!note.isChordMember) lastOnsetQ = note.onsetQ;
        if (!note.grace && !note.isChordMember) {
          cursorQ += note.durQ;
          maxEndQ = Math.max(maxEndQ, cursorQ);
        } else if (!note.grace) {
          maxEndQ = Math.max(maxEndQ, note.onsetQ - measureStartQ + note.durQ);
        }
      }
    } else if (tag === 'backup') {
      for (const backupNode of asArray(rawValue)) {
        if (!isObject(backupNode)) fail('backup', where, 'empty <backup>');
        checkChildren(backupNode, 'backup', where, ALLOWED_BACKUP_FORWARD_TAGS);
        const divisions = normalizeDivisions(part, where);
        const dur = toNumber(backupNode.duration, 'backup/duration', where) / divisions;
        if (!Number.isFinite(dur) || dur < 0) fail('backup', where, 'invalid backup duration');
        cursorQ -= dur;
        if (cursorQ < -1e-9) fail('backup', where, 'backup moves cursor before measure start');
        if (cursorQ < 0) cursorQ = 0;
        lastOnsetQ = null;
      }
    } else if (tag === 'forward') {
      for (const forwardNode of asArray(rawValue)) {
        if (!isObject(forwardNode)) fail('forward', where, 'empty <forward>');
        checkChildren(forwardNode, 'forward', where, ALLOWED_BACKUP_FORWARD_TAGS);
        const divisions = normalizeDivisions(part, where);
        const dur = toNumber(forwardNode.duration, 'forward/duration', where) / divisions;
        if (!Number.isFinite(dur) || dur < 0) fail('forward', where, 'invalid forward duration');
        cursorQ += dur;
        maxEndQ = Math.max(maxEndQ, cursorQ);
        lastOnsetQ = null;
      }
    } else if (tag === 'attributes') {
      for (const attrNode of asArray(rawValue)) {
        if (!isObject(attrNode)) fail('attributes', where, 'empty <attributes>');
        applyAttributes(part, attrNode, measureStartQ + cursorQ, state, where);
      }
    } else if (tag === 'figured-bass') {
      for (const fbNode of asArray(rawValue)) {
        if (!isObject(fbNode)) fail('figured-bass', where, 'empty <figured-bass>');
        const nominalEndQ = measureStartQ + (state.beatsPerBar && state.beatType
          ? state.beatsPerBar * (4 / state.beatType) : maxEndQ);
        const figure = parseFiguredBass(
          fbNode, { ...state, part }, measureStartQ + cursorQ, measureStartQ, nominalEndQ, where,
        );
        figure.elementIndex = state.figureCount;
        state.figureCount += 1;
        measureFigures.push(figure);
      }
    } else {
      fail(tag, where, 'unsupported measure element');
    }
  }

  const durationQ = Math.max(maxEndQ, cursorQ);
  part.measures.push({ index: measureIdx, number: measureNo, onsetQ: measureStartQ, durationQ });
  part.measureStartQ = measureStartQ + durationQ;
  return { notes: measureNotes, figures: measureFigures, durationQ };
}

/**
 * Parse a MusicXML score-partwise document into raw note/figure timelines.
 *
 * CONTRACT v0.2 §4.5. `key` is the human-supplied key from source.json; it is
 * never inferred. It is used only as a fallback for score.keyMode and to make
 * the contract's `key` argument meaningful; buildExample uses it for degrees.
 */
export function parseMusicXML(xmlText, { bassVoice, key } = {}) {
  if (typeof xmlText !== 'string' || xmlText.trim() === '') {
    throw unsupported('score-partwise', 'document', 'empty XML input');
  }

  let doc;
  let orderByPart;
  try {
    doc = parser.parse(xmlText);
    orderByPart = measureTagOrder(xmlText);
  } catch (cause) {
    const err = new Error(`E_MUSICXML_UNSUPPORTED: malformed XML (${cause && cause.message ? cause.message : cause})`);
    err.code = E_UNSUPPORTED;
    err.element = 'document';
    err.where = 'document';
    throw err;
  }

  const roots = Object.keys(doc || {}).filter((k) => !k.startsWith('?'));
  if (roots.length !== 1 || roots[0] !== 'score-partwise') {
    fail(roots[0] || 'document', 'document', 'only <score-partwise> is supported');
  }
  const root = doc['score-partwise'];
  if (!isObject(root)) fail('score-partwise', 'document', 'empty score');
  checkChildren(root, 'score-partwise', 'document', ALLOWED_SCORE_TAGS);

  // part-list is metadata; read part names only.
  const partNames = new Map();
  const partList = root['part-list'];
  for (const scorePart of asArray(partList ? partList['score-part'] : undefined)) {
    if (isObject(scorePart) && scorePart['@_id'] !== undefined) {
      const name = textOf(scorePart['part-name']);
      partNames.set(String(scorePart['@_id']), name || null);
    }
  }

  const partNodes = asArray(root.part);
  if (partNodes.length === 0) fail('part', 'document', 'score has no <part>');

  const state = {
    divisions: null,
    keyFifths: null,
    keyMode: key && (key.mode === 'major' || key.mode === 'minor') ? key.mode : null,
    beatsPerBar: null,
    beatType: null,
    divisionsChanged: false,
    figureCount: 0,
    warnings: [],
  };

  const parts = [];
  const notes = [];
  const figures = [];

  partNodes.forEach((partNode, partOffset) => {
    if (!isObject(partNode)) fail('part', 'document', 'empty <part>');
    const partIndex = partOffset + 1;
    const where = `part[${partIndex}]`;
    checkChildren(partNode, 'part', where, new Set(['measure']));
    const part = newPartState(partIndex, partNames.get(String(partNode['@_id'])) || null, where);

    const measureNodes = asArray(partNode.measure);
    if (measureNodes.length === 0) fail('measure', where, 'part has no <measure>');
    measureNodes.forEach((measureNode, measureOffset) => {
      if (!isObject(measureNode)) fail('measure', where, 'empty <measure>');
      const rawNo = measureNode['@_number'];
      const measureNo = rawNo === undefined ? measureOffset + 1 : rawNo;
      const measureWhere = `${where}.measure[${measureOffset + 1}]`;
      const orderTags = orderByPart && orderByPart[partOffset]
        ? orderByPart[partOffset][measureOffset] : null;
      const parsed = parseMeasure(
        measureNode, part, state, measureOffset, measureNo, measureWhere, orderTags,
      );
      notes.push(...parsed.notes);
      figures.push(...parsed.figures);
    });

    if (part.initialDivisions !== null && state.divisions === null) {
      state.divisions = part.initialDivisions;
    }
    if (part.initialDivisions !== null && part.divisions !== null
      && part.divisions !== part.initialDivisions) {
      state.divisionsChanged = true;
    }
    part.nStaves = Math.max(part.nStaves, part.maxStaff);
    for (const [staff, timeline] of part.clefs) {
      timeline.sort((a, b) => a.onsetQ - b.onsetQ);
      part.clefs.set(staff, timeline);
    }
    parts.push({
      partIndex: part.partIndex,
      name: part.name,
      nStaves: part.nStaves,
      measures: part.measures,
    });
  });

  if (state.divisions === null) {
    fail('divisions', 'document', 'no <divisions> declared');
  }
  if (state.beatsPerBar === null || state.beatType === null) {
    fail('time', 'document', 'no <time> declared');
  }

  if (state.divisionsChanged) {
    state.warnings.push({
      code: 'divisions_changed',
      message: 'divisions change normalized to quarter units per part',
      where: 'score',
    });
  }
  if (parts.length > 1) {
    const divisionSets = new Set(parts.map((p) => {
      const first = p.measures[0];
      return first ? `${p.partIndex}:${state.divisions}` : `${p.partIndex}:?`;
    }));
    // per-part divisions are normalized by each part's own cursor; the meta
    // value is the score-level one from the first part.
    if (divisionSets.size > 1) {
      state.warnings.push({
        code: 'divisions_per_part',
        message: 'parts declare divisions independently; all onsets normalized to quarters',
        where: 'score',
      });
    }
  }

  if (bassVoice) {
    const known = new Set(notes.map((n) => n.voiceId));
    if (!known.has(bassVoice)) {
      fail('bass_voice', 'source.json', `bassVoice "${bassVoice}" not found in score`);
    }
  }

  return {
    score: {
      divisions: state.divisions,
      beatsPerBar: state.beatsPerBar,
      beatType: state.beatType,
      keyFifths: state.keyFifths,
      keyMode: state.keyMode,
      measures: parts[0] ? parts[0].measures : [],
    },
    parts,
    notes,
    figures,
    warnings: state.warnings,
  };
}

export const MUSICXML_ERROR = Object.freeze({ UNSUPPORTED: E_UNSUPPORTED });
