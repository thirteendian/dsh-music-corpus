import test from 'node:test';
import assert from 'node:assert/strict';

import {
  classifyFigure,
  parseFigureText,
  attachFigures,
} from '../../src/core/figures.mjs';

test('classifyFigure: six kinds (INV1)', () => {
  assert.deepEqual(classifyFigure({ text: null, hasFigureElement: false }), {
    figure: null, figure_kind: 'absent', figure_extended: false,
  });
  assert.deepEqual(classifyFigure({ text: '', hasFigureElement: true }), {
    figure: '', figure_kind: 'placeholder', figure_extended: false,
  });
  assert.deepEqual(classifyFigure({ text: '4', hasFigureElement: true }), {
    figure: '4', figure_kind: 'single', figure_extended: false,
  });
  assert.deepEqual(classifyFigure({ text: '#6', hasFigureElement: true }), {
    figure: '#6', figure_kind: 'accidental', figure_extended: false,
  });
  assert.deepEqual(classifyFigure({ text: '6/4', hasFigureElement: true }), {
    figure: '6/4', figure_kind: 'compound', figure_extended: false,
  });
  assert.deepEqual(classifyFigure({ text: '4', hasFigureElement: true, hasExtend: true }), {
    figure: '4', figure_kind: 'extended', figure_extended: true,
  });
});

test('classifyFigure: INV1 holds for element presence', () => {
  for (const text of [null, '', '5', '6/4', '#7']) {
    assert.equal(classifyFigure({ text, hasFigureElement: false }).figure, null);
  }
  assert.equal(classifyFigure({ text: '', hasFigureElement: true }).figure, '');
  // An extend flag cannot turn a placeholder into a number.
  const placeholder = classifyFigure({ text: '', hasFigureElement: true, hasExtend: true });
  assert.equal(placeholder.figure, '');
  assert.equal(placeholder.figure_kind, 'placeholder');
  assert.equal(placeholder.figure_extended, true);
});

test('classifyFigure: trims and defaults', () => {
  assert.equal(classifyFigure({ text: ' 5 ', hasFigureElement: true }).figure, '5');
  assert.equal(classifyFigure().figure_kind, 'absent');
  assert.equal(classifyFigure({ text: 'b5', hasFigureElement: true }).figure_kind, 'accidental');
  assert.equal(classifyFigure({ text: '♯4', hasFigureElement: true }).figure_kind, 'accidental');
});

test('parseFigureText: single, accidental and compound', () => {
  assert.deepEqual(parseFigureText('4'), {
    base: '4', prefix: null, suffix: null, accidental: null,
  });
  assert.deepEqual(parseFigureText('#6'), {
    base: '6', prefix: '#', suffix: null, accidental: '#',
  });
  assert.deepEqual(parseFigureText('6#'), {
    base: '6', prefix: null, suffix: '#', accidental: '#',
  });
  assert.deepEqual(parseFigureText('b5'), {
    base: '5', prefix: 'b', suffix: null, accidental: 'b',
  });
  assert.deepEqual(parseFigureText('6/4'), {
    base: '6/4', prefix: null, suffix: null, accidental: null,
  });
  assert.deepEqual(parseFigureText(''), {
    base: '', prefix: null, suffix: null, accidental: null,
  });
  assert.deepEqual(parseFigureText('x'), {
    base: 'x', prefix: null, suffix: null, accidental: null,
  });
});

function makeEvents() {
  return [
    { id: 'b0', onset_q: 0, dur_q: 4 },
    { id: 'b1', onset_q: 4, dur_q: 4 },
    { id: 'b2', onset_q: 8, dur_q: 4 },
  ];
}

test('attachFigures: onset, within, unextended overlap and unattached warnings', () => {
  const events = makeEvents();
  const timeline = [
    { onset_q: 0, dur_q: 2, text: '5/3', hasExtend: false, elementIndex: 0 },
    { onset_q: 2, dur_q: 1, text: '4', hasExtend: false, elementIndex: 1 },
    { onset_q: 9, dur_q: 1, text: '7', hasExtend: false, elementIndex: 2 },
    { onset_q: 40, dur_q: 1, text: '2', hasExtend: false, elementIndex: 3 },
  ];
  const result = attachFigures(events, timeline);
  const codes = result.warnings.map((w) => w.code);

  assert.equal(result.events[0].figure, '5/3');
  assert.equal(result.events[0].figure_kind, 'compound');
  assert.deepEqual(result.events[0].figures_within, [{ offset_q: 2, text: '4' }]);
  assert.equal(result.events[1].figure, null);
  assert.equal(result.events[1].figure_kind, 'absent');
  assert.equal(result.events[2].figure, null);
  assert.ok(codes.includes('figure_unattached'));
  // The b0 figure is shorter than its event, so no overlap warning.
  assert.equal(codes.includes('figure_overlap'), false);
});

test('attachFigures: extension marks later events without repeating the number', () => {
  const events = makeEvents();
  const result = attachFigures(events, [
    { onset_q: 4, dur_q: 8, text: '6', hasExtend: true, elementIndex: 0 },
  ]);

  assert.equal(result.events[1].figure, '6');
  assert.equal(result.events[1].figure_kind, 'extended');
  assert.equal(result.events[1].figure_extended, true);
  assert.equal(result.events[2].figure, null);
  assert.equal(result.events[2].figure_extended, true);
  // INV1: null figure still means 'absent' even when an extension touches it.
  assert.equal(result.events[2].figure_kind, 'absent');
  assert.deepEqual(result.warnings, []);
});

test('attachFigures: non-extended figure spanning events warns figure_overlap', () => {
  const events = makeEvents();
  const result = attachFigures(events, [
    { onset_q: 0, dur_q: 6, text: '5', hasExtend: false, elementIndex: 0 },
  ]);
  assert.equal(result.events[0].figure, '5');
  assert.equal(result.events[0].figure_kind, 'single');
  assert.equal(result.warnings.length, 1);
  assert.equal(result.warnings[0].code, 'figure_overlap');
});

test('attachFigures: two figures at one onset combine as compound', () => {
  const result = attachFigures(makeEvents(), [
    { onset_q: 0, dur_q: 1, text: '5', hasExtend: false, elementIndex: 1 },
    { onset_q: 0, dur_q: 1, text: '3', hasExtend: false, elementIndex: 0 },
  ]);
  assert.equal(result.events[0].figure, '5/3');
  assert.equal(result.events[0].figure_kind, 'compound');
});

test('attachFigures: does not mutate inputs and normalises untouched events', () => {
  const events = makeEvents();
  const timeline = [{ onset_q: 0, dur_q: 1, text: '4', hasExtend: false, elementIndex: 0 }];
  const before = JSON.stringify({ events, timeline });
  const result = attachFigures(events, timeline);
  assert.equal(JSON.stringify({ events, timeline }), before);

  assert.equal(result.events[0].figure, '4');
  assert.equal(result.events[0].figure_kind, 'single');
  assert.equal(result.events[1].figure, null);
  assert.equal(result.events[1].figure_kind, 'absent');
  assert.deepEqual(result.events[1].figures_within, []);
});

test('attachFigures: empty timeline yields normalised clones', () => {
  const result = attachFigures(makeEvents(), []);
  assert.equal(result.warnings.length, 0);
  for (const event of result.events) {
    assert.equal(event.figure, null);
    assert.equal(event.figure_kind, 'absent');
    assert.deepEqual(event.figures_within, []);
  }
});

test('attachFigures: malformed input throws E_FIGURE', () => {
  assert.throws(() => attachFigures(null, []), (err) => err.code === 'E_FIGURE');
  assert.throws(() => attachFigures([{}], []), (err) => err.code === 'E_FIGURE');
  assert.throws(
    () => attachFigures(makeEvents(), [{ onset_q: Number.NaN, text: '4' }]),
    (err) => err.code === 'E_FIGURE',
  );
});
