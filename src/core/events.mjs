// Build deterministic bass_event / slice rows + events.jsonl from a MusicXML
// example pack. CONTRACT v0.2 §4.6 and §2.2.
//
// All interval / consonance / motion / metric / canonical values come from
// owner A's frozen pure functions (INV2). This module never guesses a key
// (INV5), never invents prep/res when the voice has no neighbour, and never
// serializes timestamps.

import { createHash } from 'node:crypto';
import { parseMusicXML } from './musicxml.mjs';
import { letterIndex } from './pitch.mjs';
import {
  intervalBetween,
  consonanceOf,
  signedInterval,
  motionOf,
  metricWeight,
  metricBucket,
} from './intervals.mjs';
import { classifyFigure } from './figures.mjs';
import { canonicalBassKey } from './canonical.mjs';

export const EVENTS_SCHEMA = 'partimento.events/v0';
export const BUILDER_VERSION = '0.1.0';
const E_EVENTS_SHAPE = 'E_EVENTS_SHAPE';
const E_MUSICXML_UNSUPPORTED = 'E_MUSICXML_UNSUPPORTED';
const EPS = 1e-9;

const round = (n) => Math.round(n * 1e6) / 1e6;

function shapeError(message, where) {
  const err = new Error(`E_EVENTS_SHAPE: ${message}${where ? ` (${where})` : ''}`);
  err.code = E_EVENTS_SHAPE;
  if (where) err.where = where;
  return err;
}

function musicXmlError(element, where, detail) {
  const err = new Error(`E_MUSICXML_UNSUPPORTED: <${element}> is not supported (${detail})`);
  err.code = E_MUSICXML_UNSUPPORTED;
  err.element = element;
  err.where = where;
  return err;
}

const LETTERS = 'CDEFGAB';

const MAJOR_TONIC_LETTER = new Map([
  [0, 'C'], [1, 'G'], [2, 'D'], [3, 'A'], [4, 'E'], [5, 'B'], [6, 'F'], [7, 'C'],
  [-1, 'F'], [-2, 'B'], [-3, 'E'], [-4, 'A'], [-5, 'D'], [-6, 'G'], [-7, 'C'],
]);

function tonicLetterFor(key, keyFifths, keyMode) {
  // Prefer the human-declared label (INV5: key is never inferred), but only
  // when its letter agrees with the declared tonic pitch class.
  if (key && typeof key.label === 'string') {
    const letter = key.label.trim().charAt(0).toUpperCase();
    const naturalPc = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[letter];
    if (LETTERS.includes(letter) && naturalPc === key.local_tonic_pc) return letter;
    if (LETTERS.includes(letter) && key.mode === 'minor') {
      // A flat/sharp tonic label ("Bb major") still gives the correct letter.
      return letter;
    }
  }
  const mode = keyMode || (key && key.mode) || null;
  if (Number.isInteger(keyFifths) && MAJOR_TONIC_LETTER.has(keyFifths)) {
    const major = MAJOR_TONIC_LETTER.get(keyFifths);
    if (mode === 'minor') {
      const idx = (letterIndex({ step: major }) - 3 + 7) % 7;
      return LETTERS[idx];
    }
    return major;
  }
  return null;
}

function degreeOf(pitch, tonicLetter) {
  if (!tonicLetter) return null;
  const tonicIdx = LETTERS.indexOf(tonicLetter);
  const noteIdx = LETTERS.indexOf(pitch.step);
  if (tonicIdx < 0 || noteIdx < 0) return null;
  return ((noteIdx - tonicIdx + 7) % 7) + 1;
}

function computeFigures(events, figureTimeline, warnings) {
  const figures = [...figureTimeline].sort(
    (a, b) => a.onsetQ - b.onsetQ || a.elementIndex - b.elementIndex,
  );
  const attached = new Set();
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i];
    const start = event._onsetQ;
    const end = event._onsetQ + event._durQ;
    let primary = null;
    const within = [];
    for (const figure of figures) {
      const fStart = figure.onsetQ;
      const fEnd = figure.onsetQ + figure.durQ;
      const overlaps = fStart < end - EPS && fEnd > start + EPS;
      if (!overlaps) continue;
      attached.add(figure.elementIndex);
      if (fStart <= start + EPS) {
        if (primary === null || fStart >= primary.onsetQ - EPS) primary = figure;
      } else if (fStart > start + EPS && fStart < end - EPS) {
        within.push({ offset_q: round(fStart - start), text: figure.text });
      }
    }
    within.sort((a, b) => a.offset_q - b.offset_q);
    const classified = primary
      ? classifyFigure({
        text: primary.text,
        hasFigureElement: primary.hasFigureElement !== false,
        hasExtend: primary.hasExtend === true,
      })
      : classifyFigure({ text: null, hasFigureElement: false, hasExtend: false });
    event.figure = classified.figure;
    event.figure_kind = classified.figure_kind;
    event.figure_extended = classified.figure_extended === true;
    event.figures_within = within;
    if (primary) {
      event._figureOnsetQ = primary.onsetQ;
    }
  }

  // Overlap between two figures is a data smell, not a reason to drop one.
  for (let i = 1; i < figures.length; i += 1) {
    const prev = figures[i - 1];
    if (figures[i].onsetQ < prev.onsetQ + prev.durQ - EPS) {
      warnings.push({
        code: 'figure_overlap',
        message: `figured-bass overlap at onset ${round(figures[i].onsetQ)}`,
        where: `figured-bass[${figures[i].elementIndex}]`,
      });
    }
  }
  for (const figure of figures) {
    if (!attached.has(figure.elementIndex)) {
      warnings.push({
        code: 'figure_unattached',
        message: `figured-bass at onset ${round(figure.onsetQ)} does not overlap any bass event`,
        where: `figured-bass[${figure.elementIndex}]`,
      });
    }
  }
}

function buildVoiceAttacks(notes, voices) {
  // Per voice: merge tie chains into "attacks" so prep/res look at the note
  // that was actually struck, never at a tie continuation.
  const byVoice = new Map();
  for (const voiceId of voices) byVoice.set(voiceId, []);
  for (const note of notes) {
    if (!byVoice.has(note.voiceId)) continue;
    if (note.isRest || note.grace) continue;
    byVoice.get(note.voiceId).push(note);
  }
  const attacksByVoice = new Map();
  const attackOfNote = new Map();
  for (const [voiceId, list] of byVoice) {
    list.sort((a, b) => a.onsetQ - b.onsetQ || a.noteId.localeCompare(b.noteId));
    const attacks = [];
    for (const note of list) {
      const last = attacks[attacks.length - 1];
      const isContinuation = note.tieStop && last && last.midi === note.pitch.midi
        && Math.abs(note.onsetQ - last.endQ) < 1e-6;
      if (isContinuation) {
        last.endQ = Math.max(last.endQ, note.onsetQ + note.durQ);
        attackOfNote.set(note.noteId, last);
        continue;
      }
      const attack = {
        note,
        onsetQ: note.onsetQ,
        endQ: note.onsetQ + note.durQ,
        midi: note.pitch.midi,
        name: note.pitch.name,
        index: attacks.length,
      };
      attacks.push(attack);
      attackOfNote.set(note.noteId, attack);
    }
    attacksByVoice.set(voiceId, attacks);
  }
  return { attacksByVoice, attackOfNote };
}

function classifyPrep(prevAttack, currentAttack, voiceId) {
  if (!prevAttack) return null;
  let kind;
  if (prevAttack.midi === currentAttack.midi) {
    kind = 'common_tone';
  } else {
    const step = signedInterval(
      prevAttack.midi, prevAttack.note.pitch.step,
      currentAttack.midi, currentAttack.note.pitch.step,
    );
    kind = Math.abs(step.dia) === 1 && Math.abs(step.semi) <= 2 ? 'step' : 'leap';
  }
  return {
    kind,
    voice_id: voiceId,
    pitch: prevAttack.name,
    onset_q: round(prevAttack.onsetQ),
  };
}

function classifyRes(nextAttack, currentAttack, voiceId, bassOnsetQ) {
  if (!nextAttack) return null;
  const semi = nextAttack.midi - currentAttack.midi;
  let kind;
  if (semi === 0) {
    kind = 'same_pitch';
  } else {
    const step = signedInterval(
      currentAttack.midi, currentAttack.note.pitch.step,
      nextAttack.midi, nextAttack.note.pitch.step,
    );
    kind = Math.abs(step.dia) === 1 && Math.abs(step.semi) <= 2 ? 'step' : 'leap';
  }
  const direction = semi > 0 ? 'up' : semi < 0 ? 'down' : 'same';
  return {
    kind,
    direction,
    pitch: nextAttack.name,
    offset_q: round(nextAttack.onsetQ - bassOnsetQ),
  };
}

function dissonanceType(interval, res) {
  if (consonanceOf(interval) !== 'dissonant') return null;
  if (!res || res.kind === 'same_pitch') return 'other';
  // Resolution must be a downward step for the traditional suspension labels.
  if (res.direction !== 'down') return 'other';
  const simple = interval.semitones;
  const compound = interval.compound;
  if (simple === 5) return '4-3';
  if (compound && (simple === 10 || simple === 11)) return '7-6';
  if (compound && (simple === 1 || simple === 2)) return '9-8';
  if (!compound && (simple === 1 || simple === 2)) return '2-1';
  return 'other';
}

function intervalObject(interval) {
  return {
    semitones: interval.semitones,
    diatonic: interval.diatonic,
    octaves: interval.octaves,
    compound: interval.compound,
    quality: interval.quality,
  };
}

function resolveKey(sourceJson) {
  const key = sourceJson && sourceJson.key;
  if (!key || !Number.isInteger(key.local_tonic_pc)
    || key.local_tonic_pc < 0 || key.local_tonic_pc > 11) {
    throw shapeError('source.json.key.local_tonic_pc must be an integer 0..11', 'source.json');
  }
  if (key.mode !== 'major' && key.mode !== 'minor') {
    throw shapeError('source.json.key.mode must be "major" or "minor"', 'source.json');
  }
  if (typeof sourceJson.example_id !== 'string' || sourceJson.example_id === '') {
    throw shapeError('source.json.example_id is required', 'source.json');
  }
  if (typeof sourceJson.bass_voice !== 'string' || sourceJson.bass_voice === '') {
    throw shapeError('source.json.bass_voice is required', 'source.json');
  }
  return key;
}

/**
 * Build the deterministic event bundle for one example.
 *
 * @param {{ sourceJson: object, xmlText: string }} input
 * @returns {{ meta: object, bassEvents: object[], slices: object[], warnings: object[] }}
 */
export function buildExample({ sourceJson, xmlText }) {
  const key = resolveKey(sourceJson);
  const parsed = parseMusicXML(xmlText, {
    bassVoice: sourceJson.bass_voice,
    key,
  });
  const warnings = [...parsed.warnings];
  const { beatsPerBar, beatType, keyFifths, keyMode } = parsed.score;
  const mode = key.mode;
  const localTonicPc = key.local_tonic_pc;
  const tonicLetter = tonicLetterFor(key, keyFifths, keyMode);
  if (!tonicLetter) {
    warnings.push({
      code: 'tonic_letter_unknown',
      message: 'could not derive a tonic letter; degree left null',
      where: 'source.json',
    });
  } else {
    const naturalPc = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[tonicLetter];
    if (naturalPc !== localTonicPc) {
      warnings.push({
        code: 'key_letter_pc_mismatch',
        message: `declared local_tonic_pc=${localTonicPc} does not match tonic letter ${tonicLetter}`,
        where: 'source.json',
      });
    }
  }

  if (sourceJson.time) {
    const declared = sourceJson.time;
    if (declared.beats_per_bar !== beatsPerBar || declared.beat_type !== beatType) {
      warnings.push({
        code: 'time_source_mismatch',
        message: 'source.json.time differs from MusicXML <time>; MusicXML used',
        where: 'source.json',
      });
    }
  }

  const partById = new Map(parsed.parts.map((part) => [part.partIndex, part]));
  const beatUnitQ = 4 / beatType;

  // --- bass events -------------------------------------------------------
  const bassNotes = parsed.notes
    .filter((note) => note.voiceId === sourceJson.bass_voice && !note.isRest && !note.grace)
    .sort((a, b) => a.onsetQ - b.onsetQ || a.noteId.localeCompare(b.noteId));
  for (const note of bassNotes) {
    if (note.isChordMember) {
      throw musicXmlError('chord', `voice ${note.voiceId}`, 'chord members in the bass voice are not supported');
    }
  }

  const rawEvents = [];
  for (const note of bassNotes) {
    const previous = rawEvents[rawEvents.length - 1];
    const canMergeTie = note.tieStop && previous
      && previous.midi === note.pitch.midi
      && previous.tieStart
      && Math.abs(note.onsetQ - (previous.onsetQ + previous.durQ)) < 1e-6;
    if (canMergeTie) {
      previous.durQ = note.onsetQ + note.durQ - previous.onsetQ;
      previous.tieStart = note.tieStart;
      previous.tieStop = previous.tieStop || note.tieStop;
      continue;
    }
    if (note.tieStop && !canMergeTie) {
      warnings.push({
        code: 'tie_merge_failed',
        message: `tie stop at onset ${round(note.onsetQ)} has no matching tie start`,
        where: `note ${note.noteId}`,
      });
    }
    rawEvents.push({
      noteId: note.noteId,
      note,
      onsetQ: note.onsetQ,
      durQ: note.durQ,
      midi: note.pitch.midi,
      tieStart: note.tieStart,
      tieStop: note.tieStop,
      measureIdx: note.measureIdx,
      staff: note.staff,
      clef: note.clef,
      voiceId: note.voiceId,
    });
  }

  // Passing tones: a bass sounding shorter than 1/8 is folded into the
  // previous bass_event (CONTRACT §4.6) and never becomes its own row.
  const mergedEvents = [];
  for (const event of rawEvents) {
    if (event.durQ < 0.5 - EPS) {
      const previous = mergedEvents[mergedEvents.length - 1];
      if (previous) {
        previous.durQ = event.onsetQ + event.durQ - previous.onsetQ;
        warnings.push({
          code: 'passing_merged',
          message: `bass note ${event.note.pitch.name} at onset ${round(event.onsetQ)} merged into previous event`,
          where: `note ${event.noteId}`,
        });
        continue;
      }
      warnings.push({
        code: 'passing_unmerged',
        message: 'first bass event is shorter than 1/8 and has no previous event',
        where: `note ${event.noteId}`,
      });
    }
    mergedEvents.push({ ...event });
  }

  const bassEvents = mergedEvents.map((event, seq) => {
    const part = partById.get(event.note.partIndex);
    const measure = part && part.measures[event.measureIdx];
    const measureStartQ = measure ? measure.onsetQ : 0;
    const beatInBar = round((event.onsetQ - measureStartQ) / beatUnitQ + 1);
    const weight = metricWeight(beatInBar, beatsPerBar);
    return {
      type: 'bass_event',
      id: `b${seq}`,
      seq,
      measure: event.measureIdx + 1,
      beat: beatInBar,
      onset_q: round(event.onsetQ),
      dur_q: round(event.durQ),
      note: event.note.pitch.name,
      midi: event.midi,
      local_tonic_pc: localTonicPc,
      mode,
      degree: degreeOf(event.note.pitch, tonicLetter),
      interval_prev: null,
      direction: null,
      metric_weight: weight,
      metric_bucket: metricBucket(weight),
      moto: null,
      figure: null,
      figure_kind: 'absent',
      figure_extended: false,
      figures_within: [],
      cadence_context: null,
      clef: event.clef,
      canonical_key_strict: '',
      canonical_key_loose: '',
      // internal (stripped by the serializer)
      _onsetQ: round(event.onsetQ),
      _durQ: round(event.durQ),
      _pitch: event.note.pitch,
      _measureIdx: event.measureIdx,
    };
  });

  for (let i = 1; i < bassEvents.length; i += 1) {
    const prev = bassEvents[i - 1];
    const cur = bassEvents[i];
    const signed = signedInterval(prev._pitch.midi, prev._pitch.step, cur._pitch.midi, cur._pitch.step);
    cur.interval_prev = { semi: signed.semi, dia: signed.dia };
    cur.direction = signed.direction;
  }

  computeFigures(bassEvents, parsed.figures, warnings);

  // canonical keys are sequence-level: compute them on the finished rows.
  const canonicalInput = bassEvents.map((event) => ({
    ...event,
    onset_q: event._onsetQ,
    dur_q: event._durQ,
    interval_semi: event.interval_prev ? event.interval_prev.semi : null,
    interval_dia: event.interval_prev ? event.interval_prev.dia : null,
  }));
  const strict = canonicalBassKey(canonicalInput, { mode: 'strict' });
  const loose = canonicalBassKey(canonicalInput, { mode: 'loose' });
  for (const event of bassEvents) {
    event.canonical_key_strict = strict;
    event.canonical_key_loose = loose;
  }

  // --- slices ------------------------------------------------------------
  const upperVoices = [...new Set(parsed.notes
    .filter((note) => !note.isRest && !note.grace && note.voiceId !== sourceJson.bass_voice)
    .map((note) => note.voiceId))].sort();
  const { attacksByVoice, attackOfNote } = buildVoiceAttacks(parsed.notes, upperVoices);

  const upperNotes = parsed.notes
    .filter((note) => !note.isRest && !note.grace && note.voiceId !== sourceJson.bass_voice)
    .sort((a, b) => a.onsetQ - b.onsetQ
      || a.voiceId.localeCompare(b.voiceId)
      || a.pitch.midi - b.pitch.midi
      || a.noteId.localeCompare(b.noteId));

  const slices = [];
  for (const bassEvent of bassEvents) {
    const start = bassEvent._onsetQ;
    const end = start + bassEvent._durQ;
    const inWindow = upperNotes.filter(
      (note) => note.onsetQ >= start - EPS && note.onsetQ < end - EPS,
    );
    inWindow.sort((a, b) => a.onsetQ - b.onsetQ
      || a.voiceId.localeCompare(b.voiceId)
      || a.pitch.midi - b.pitch.midi
      || a.noteId.localeCompare(b.noteId));
    inWindow.forEach((note, sliceIndex) => {
      const bassMidi = bassEvent.midi;
      const noteMidi = note.pitch.midi;
      const lowerFirst = noteMidi >= bassMidi;
      const interval = lowerFirst
        ? intervalBetween(bassMidi, bassEvent._pitch.step, noteMidi, note.pitch.step)
        : intervalBetween(noteMidi, note.pitch.step, bassMidi, bassEvent._pitch.step);
      const attack = attackOfNote.get(note.noteId);
      const attacks = attacksByVoice.get(note.voiceId) || [];
      const attackIndex = attack ? attack.index : -1;
      const prevAttack = attackIndex > 0 ? attacks[attackIndex - 1] : null;
      const nextAttack = attackIndex >= 0 && attackIndex + 1 < attacks.length
        ? attacks[attackIndex + 1] : null;
      const prep = classifyPrep(prevAttack, attack, note.voiceId);
      const res = classifyRes(nextAttack, attack, note.voiceId, start);
      slices.push({
        type: 'slice',
        id: `${bassEvent.id}.s${sliceIndex}`,
        bass_event_id: bassEvent.id,
        offset_q: round(note.onsetQ - start),
        voice_id: note.voiceId,
        staff: note.staff,
        note: note.pitch.name,
        midi: noteMidi,
        interval: intervalObject(interval),
        consonance: consonanceOf(interval),
        dissonance_type: dissonanceType(interval, res),
        motion: null,
        prev_interval: null,
        prep,
        res,
        texture: 'two_voice',
        imitation_id: null,
        // internal
        _onsetQ: round(note.onsetQ),
      });
    });
  }

  // prev_interval / motion are computed from the previous distinct onset in
  // the same upper voice; the first slice of a voice has null for both.
  const lastByVoice = new Map();
  for (const slice of slices) {
    const previous = lastByVoice.get(slice.voice_id) || null;
    if (previous) {
      slice.prev_interval = {
        semitones: previous.interval.semitones,
        diatonic: previous.interval.diatonic,
      };
      const previousBass = bassEvents.find((event) => event.id === previous.bass_event_id);
      slice.motion = motionOf({
        bassPrevMidi: previousBass.midi,
        bassMidi: bassEvents.find((event) => event.id === slice.bass_event_id).midi,
        upPrevMidi: previous.midi,
        upMidi: slice.midi,
      });
    }
    lastByVoice.set(slice.voice_id, slice);
  }

  const scoreSha256 = createHash('sha256').update(Buffer.from(xmlText, 'utf8')).digest('hex');
  const explicitCount = bassEvents.filter((event) => event.figure_kind !== 'absent').length;
  let figureDensity;
  if (parsed.figures.length === 0) figureDensity = 'absent';
  else if (bassEvents.length === 0) figureDensity = 'absent';
  else if (explicitCount / bassEvents.length < 0.3) figureDensity = 'sparse';
  else figureDensity = 'explicit';

  const meta = {
    type: 'meta',
    schema: EVENTS_SCHEMA,
    example_id: sourceJson.example_id,
    score_sha256: scoreSha256,
    key: {
      local_tonic_pc: localTonicPc,
      mode,
      label: typeof key.label === 'string' ? key.label : null,
    },
    time: {
      beats_per_bar: beatsPerBar,
      beat_type: beatType,
    },
    divisions: parsed.score.divisions,
    bass_voice: sourceJson.bass_voice,
    figure_density: figureDensity,
    builder_version: BUILDER_VERSION,
  };

  // Public contract rows only: internal timeline fields (_onsetQ/_durQ/_pitch/...)
  // are build-time scaffolding and must not leak to callers or the JSONL surface.
  return {
    meta,
    bassEvents: bassEvents.map(publicRow),
    slices: slices.map(publicRow),
    warnings,
  };
}

function publicRow(row) {
  const out = {};
  for (const [key, value] of Object.entries(row)) {
    if (!key.startsWith('_')) out[key] = value;
  }
  return out;
}

const META_FIELDS = [
  'type', 'schema', 'example_id', 'score_sha256', 'key', 'time', 'divisions',
  'bass_voice', 'figure_density', 'builder_version',
];

const BASS_EVENT_FIELDS = [
  'type', 'id', 'seq', 'measure', 'beat', 'onset_q', 'dur_q', 'note', 'midi',
  'local_tonic_pc', 'mode', 'degree', 'interval_prev', 'direction',
  'metric_weight', 'metric_bucket', 'moto', 'figure', 'figure_kind',
  'figure_extended', 'figures_within', 'cadence_context', 'clef',
  'canonical_key_strict', 'canonical_key_loose',
];

const SLICE_FIELDS = [
  'type', 'id', 'bass_event_id', 'offset_q', 'voice_id', 'staff', 'note', 'midi',
  'interval', 'consonance', 'dissonance_type', 'motion', 'prev_interval',
  'prep', 'res', 'texture', 'imitation_id',
];

function pickOrdered(source, fields) {
  const out = {};
  for (const field of fields) out[field] = source[field] === undefined ? null : source[field];
  return out;
}

function normalizeInterval(interval) {
  if (!interval || typeof interval !== 'object') return null;
  return {
    semitones: interval.semitones,
    diatonic: interval.diatonic,
    octaves: interval.octaves,
    compound: interval.compound,
    quality: interval.quality,
  };
}

function normalizeFigure(inner) {
  if (!inner || typeof inner !== 'object') return inner === undefined ? null : inner;
  return { offset_q: inner.offset_q, text: inner.text };
}

function normalizePrep(prep) {
  if (!prep) return null;
  return {
    kind: prep.kind,
    voice_id: prep.voice_id,
    pitch: prep.pitch,
    onset_q: prep.onset_q,
  };
}

function normalizeRes(res) {
  if (!res) return null;
  return {
    kind: res.kind,
    direction: res.direction,
    pitch: res.pitch,
    offset_q: res.offset_q,
  };
}

function normalizeMeta(meta) {
  const out = pickOrdered(meta, META_FIELDS);
  out.key = {
    local_tonic_pc: meta.key ? meta.key.local_tonic_pc : null,
    mode: meta.key ? meta.key.mode : null,
    label: meta.key ? meta.key.label : null,
  };
  out.time = {
    beats_per_bar: meta.time ? meta.time.beats_per_bar : null,
    beat_type: meta.time ? meta.time.beat_type : null,
  };
  return out;
}

function normalizeBassEvent(event) {
  const out = pickOrdered(event, BASS_EVENT_FIELDS);
  out.interval_prev = event.interval_prev
    ? { semi: event.interval_prev.semi, dia: event.interval_prev.dia }
    : null;
  out.figures_within = Array.isArray(event.figures_within)
    ? event.figures_within.map(normalizeFigure)
    : [];
  return out;
}

function normalizeSlice(slice) {
  const out = pickOrdered(slice, SLICE_FIELDS);
  out.interval = normalizeInterval(slice.interval);
  out.prev_interval = slice.prev_interval
    ? { semitones: slice.prev_interval.semitones, diatonic: slice.prev_interval.diatonic }
    : null;
  out.prep = normalizePrep(slice.prep);
  out.res = normalizeRes(slice.res);
  return out;
}

/**
 * Deterministic JSONL: one meta line, all bass events by seq, all slices by
 * (bass_event seq, offset_q, voice_id, midi). Object key order is fixed here,
 * not left to the caller, and the text ends with a single newline.
 */
export function serializeEventsJsonl(meta, bassEvents, slices) {
  if (!meta || meta.type !== 'meta') throw shapeError('meta row required', 'serialize');
  const bass = [...(bassEvents || [])].sort((a, b) => a.seq - b.seq);
  const bassOrder = new Map(bass.map((event, index) => [event.id, index]));
  const sliceList = [...(slices || [])].sort((a, b) => {
    const ai = bassOrder.has(a.bass_event_id) ? bassOrder.get(a.bass_event_id) : Number.MAX_SAFE_INTEGER;
    const bi = bassOrder.has(b.bass_event_id) ? bassOrder.get(b.bass_event_id) : Number.MAX_SAFE_INTEGER;
    return ai - bi
      || a.offset_q - b.offset_q
      || String(a.voice_id).localeCompare(String(b.voice_id))
      || a.midi - b.midi
      || String(a.note).localeCompare(String(b.note));
  });
  const lines = [
    normalizeMeta(meta),
    ...bass.map(normalizeBassEvent),
    ...sliceList.map(normalizeSlice),
  ];
  return `${lines.map((row) => JSON.stringify(row)).join('\n')}\n`;
}

function invalid(message, line) {
  return shapeError(message, `line ${line}`);
}

function requireField(row, field, type, line) {
  const value = row[field];
  if (type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw invalid(`"${field}" must be a finite number`, line);
    }
  } else if (type === 'string') {
    if (typeof value !== 'string' || value === '') {
      throw invalid(`"${field}" must be a non-empty string`, line);
    }
  } else if (type === 'nullable-string') {
    if (value !== null && (typeof value !== 'string' || value === '')) {
      throw invalid(`"${field}" must be a non-empty string or null`, line);
    }
  } else if (type === 'boolean') {
    if (typeof value !== 'boolean') throw invalid(`"${field}" must be a boolean`, line);
  } else if (type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw invalid(`"${field}" must be an object`, line);
    }
  } else if (type === 'array') {
    if (!Array.isArray(value)) throw invalid(`"${field}" must be an array`, line);
  }
}

function validateBassEvent(row, index, line) {
  requireField(row, 'seq', 'number', line);
  requireField(row, 'id', 'string', line);
  requireField(row, 'measure', 'number', line);
  requireField(row, 'beat', 'number', line);
  requireField(row, 'onset_q', 'number', line);
  requireField(row, 'dur_q', 'number', line);
  requireField(row, 'note', 'string', line);
  requireField(row, 'midi', 'number', line);
  requireField(row, 'local_tonic_pc', 'number', line);
  requireField(row, 'mode', 'string', line);
  requireField(row, 'metric_weight', 'number', line);
  requireField(row, 'metric_bucket', 'number', line);
  requireField(row, 'figure_kind', 'string', line);
  requireField(row, 'figure_extended', 'boolean', line);
  requireField(row, 'figures_within', 'array', line);
  requireField(row, 'clef', 'string', line);
  requireField(row, 'canonical_key_strict', 'string', line);
  requireField(row, 'canonical_key_loose', 'string', line);
  if (row.seq !== index) throw invalid(`bass_event.seq must be ${index}, got ${row.seq}`, line);
  if (row.id !== `b${index}`) throw invalid(`bass_event.id must be b${index}, got ${row.id}`, line);
  if (row.mode !== 'major' && row.mode !== 'minor') throw invalid('bass_event.mode invalid', line);
  const kinds = ['absent', 'placeholder', 'single', 'accidental', 'compound', 'extended'];
  if (!kinds.includes(row.figure_kind)) throw invalid('bass_event.figure_kind invalid', line);
  const hasFigure = row.figure !== null && row.figure !== undefined && row.figure !== '';
  const isAbsent = row.figure_kind === 'absent';
  const isPlaceholder = row.figure_kind === 'placeholder';
  if (isAbsent !== (row.figure === null || row.figure === undefined)) {
    throw invalid('bass_event figure/figure_kind invariant violated (absent)', line);
  }
  if (isPlaceholder !== (row.figure === '')) {
    throw invalid('bass_event figure/figure_kind invariant violated (placeholder)', line);
  }
  if (!isAbsent && !isPlaceholder && !hasFigure) {
    throw invalid('bass_event figure/figure_kind invariant violated (explicit)', line);
  }
  if (row.interval_prev !== null) {
    requireField(row.interval_prev, 'semi', 'number', line);
    requireField(row.interval_prev, 'dia', 'number', line);
  }
  if (row.direction !== null) {
    const signOk = (row.direction === 'up' && row.interval_prev.semi > 0)
      || (row.direction === 'down' && row.interval_prev.semi < 0)
      || (row.direction === 'same' && row.interval_prev.semi === 0);
    if (!signOk) throw invalid('bass_event direction sign mismatch', line);
  } else if (row.interval_prev !== null) {
    throw invalid('bass_event direction missing', line);
  }
}

function validateSlice(row, line, bassIds) {
  requireField(row, 'id', 'string', line);
  requireField(row, 'bass_event_id', 'string', line);
  requireField(row, 'offset_q', 'number', line);
  requireField(row, 'voice_id', 'string', line);
  requireField(row, 'staff', 'number', line);
  requireField(row, 'note', 'string', line);
  requireField(row, 'midi', 'number', line);
  requireField(row, 'interval', 'object', line);
  requireField(row, 'consonance', 'string', line);
  requireField(row, 'texture', 'string', line);
  if (!bassIds.has(row.bass_event_id)) throw invalid('slice references unknown bass_event_id', line);
  if (row.offset_q < 0) throw invalid('slice.offset_q must be >= 0', line);
  const interval = row.interval;
  for (const field of ['semitones', 'diatonic', 'octaves', 'compound', 'quality']) {
    if (interval[field] === undefined) throw invalid(`slice.interval.${field} missing`, line);
  }
  if (typeof interval.semitones !== 'number' || interval.semitones < 0 || interval.semitones > 11) {
    throw invalid('slice.interval.semitones must be 0..11', line);
  }
  if (typeof interval.diatonic !== 'number' || interval.diatonic < 0 || interval.diatonic > 8) {
    throw invalid('slice.interval.diatonic must be 0..8', line);
  }
  if (interval.compound !== (interval.octaves > 0)) {
    throw invalid('slice.interval compound/octaves invariant violated', line);
  }
  if (!['perfect', 'imperfect', 'dissonant'].includes(row.consonance)) {
    throw invalid('slice.consonance invalid', line);
  }
  const expected = [0, 7].includes(interval.semitones) ? 'perfect'
    : [3, 4, 8, 9].includes(interval.semitones) ? 'imperfect' : 'dissonant';
  if (row.consonance !== expected) throw invalid('slice.consonance disagrees with interval', line);
  if (row.motion !== null && !['parallel', 'similar', 'contrary', 'oblique'].includes(row.motion)) {
    throw invalid('slice.motion invalid', line);
  }
  if (row.prep !== null) {
    requireField(row.prep, 'kind', 'string', line);
    requireField(row.prep, 'voice_id', 'string', line);
    requireField(row.prep, 'pitch', 'string', line);
    requireField(row.prep, 'onset_q', 'number', line);
  }
  if (row.res !== null) {
    requireField(row.res, 'kind', 'string', line);
    if (!['step', 'leap', 'same_pitch', 'none'].includes(row.res.kind)) {
      throw invalid('slice.res.kind invalid', line);
    }
    requireField(row.res, 'pitch', 'string', line);
    requireField(row.res, 'offset_q', 'number', line);
  }
}

/**
 * Parse and validate an events.jsonl document. Shape errors throw
 * E_EVENTS_SHAPE. Returns rows in document order.
 */
export function parseEventsJsonl(text) {
  if (typeof text !== 'string' || text.trim() === '') {
    throw shapeError('events.jsonl is empty', 'document');
  }
  const rawLines = text.split('\n');
  if (rawLines[rawLines.length - 1] === '') rawLines.pop();
  if (rawLines.length === 0) throw shapeError('events.jsonl is empty', 'document');
  const rows = rawLines.map((raw, index) => {
    if (raw.trim() === '') throw invalid('blank line', index + 1);
    let row;
    try {
      row = JSON.parse(raw);
    } catch (cause) {
      throw invalid(`invalid JSON (${cause.message})`, index + 1);
    }
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw invalid('row must be a JSON object', index + 1);
    }
    return row;
  });

  if (rows[0].type !== 'meta') throw invalid('first row must be meta', 1);
  if (rows[0].schema !== EVENTS_SCHEMA) throw invalid('meta.schema must be partimento.events/v0', 1);
  const meta = rows[0];
  const bassEvents = [];
  const slices = [];
  let phase = 'bass';
  for (let i = 1; i < rows.length; i += 1) {
    const row = rows[i];
    const line = i + 1;
    if (row.type === 'bass_event') {
      if (phase === 'slice') throw invalid('bass_event after slice', line);
      phase = 'bass';
      validateBassEvent(row, bassEvents.length, line);
      bassEvents.push(pickOrdered(row, BASS_EVENT_FIELDS));
    } else if (row.type === 'slice') {
      phase = 'slice';
      validateSlice(row, line, new Set(bassEvents.map((event) => event.id)));
      slices.push(pickOrdered(row, SLICE_FIELDS));
    } else {
      throw invalid(`unexpected row type "${row.type}"`, line);
    }
  }

  // Document order is frozen: bass events by seq, slices by
  // (bass_event_id seq, offset_q, voice_id, midi).
  const seqById = new Map(bassEvents.map((event, index) => [event.id, index]));
  for (let i = 1; i < slices.length; i += 1) {
    const a = slices[i - 1];
    const b = slices[i];
    const ai = seqById.get(a.bass_event_id);
    const bi = seqById.get(b.bass_event_id);
    const ordered = ai < bi
      || (ai === bi && (a.offset_q < b.offset_q
        || (a.offset_q === b.offset_q && (a.voice_id < b.voice_id
          || (a.voice_id === b.voice_id && a.midi <= b.midi)))));
    if (!ordered) throw invalid('slice rows are not in frozen order', i + 1);
  }

  return { meta, bassEvents, slices };
}
