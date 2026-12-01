// n-gram tokenizer for bass event sequences (CONTRACT v0.2 §4.8).
//
// token shape (internal, but shared by buildIndex and search so it must stay stable):
//   n-gram of n bass events -> n-1 transitions, each encoded as `Δsemi,Δdia,bucket`,
//   joined by ';'. Example (C3 D3 E3, C major, downbeats): `2,1,0;2,1,0`.
// Rationale: the token describes the *interior* of the n-gram, so the same melodic
// fragment indexed at different starts has the same token (position is the posting's
// start_seq, not part of the token). n itself is passed separately to
// Index.getNgramPostings(n, token).
//
// bassSeq is the midi offset sequence relative to the first event of the n-gram
// ('0,2,4' for C3 D3 E3); it is debugging/display data, never part of the token.
//
// Bounds are frozen (§5): Δsemi ∈ [-12,12], Δdia ∈ [-7,7], bucket ∈ {0,1,2,3}.
// Any n-gram with an out-of-domain transition is *not indexed* (skipped), it does not
// throw: a long/compound bass leap should not make the whole pack unbuildable.

export const NGRAM_NS = Object.freeze([3, 4, 5, 6]);

const SEMI_MIN = -12;
const SEMI_MAX = 12;
const DIA_MIN = -7;
const DIA_MAX = 7;
const BUCKET_MIN = 0;
const BUCKET_MAX = 3;

function isInt(value) {
  return Number.isInteger(value);
}

function midiOf(event) {
  return event && isInt(event.midi) ? event.midi : null;
}

function semiOf(event, prev) {
  if (event && event.interval_prev && isInt(event.interval_prev.semi)) return event.interval_prev.semi;
  const midi = midiOf(event);
  const prevMidi = midiOf(prev);
  return midi === null || prevMidi === null ? null : midi - prevMidi;
}

// Δdia is only present on real bass events. When it is missing (e.g. a query made of
// bare midi numbers) callers fall back to guessDiatonicDelta, see search.mjs.
function diaOf(event, prev) {
  if (event && event.interval_prev && isInt(event.interval_prev.dia)) return event.interval_prev.dia;
  const semi = semiOf(event, prev);
  return semi === null ? null : guessDiatonicDelta(semi);
}

function bucketOf(event) {
  if (event && isInt(event.metric_bucket)) return event.metric_bucket;
  return 0;
}

/**
 * Best-effort diatonic size for a (possibly compound, possibly negative) semitone delta.
 * Used only when the caller has no spelling (query input is midi) and to keep token
 * recall usable. 2 semitones -> 1 diatonic step, 12 -> 7, 14 -> 8, etc.
 */
export function guessDiatonicDelta(semi) {
  if (!isInt(semi)) return 0;
  const sign = semi < 0 ? -1 : 1;
  const abs = Math.abs(semi);
  const table = [0, 1, 1, 2, 2, 3, 3, 4, 5, 5, 6, 6];
  const octaves = Math.floor(abs / 12);
  const rest = abs % 12;
  return sign * (octaves * 7 + table[rest]);
}

function inDomain(semi, dia, bucket) {
  return (
    isInt(semi) && semi >= SEMI_MIN && semi <= SEMI_MAX
    && isInt(dia) && dia >= DIA_MIN && dia <= DIA_MAX
    && isInt(bucket) && bucket >= BUCKET_MIN && bucket <= BUCKET_MAX
  );
}

/**
 * tokensOf(bassEvents) -> [{ n, startSeq, token, bassSeq }]
 *
 * Every n ∈ {3,4,5,6} that fits, at every start position. Events are expected in
 * ascending seq order. N-grams containing a transition outside the frozen token domain
 * are skipped.
 */
export function tokensOf(bassEvents) {
  if (!Array.isArray(bassEvents)) {
    throw { code: 'E_BAD_REQUEST', message: 'tokensOf: bassEvents must be an array' };
  }
  const out = [];
  const len = bassEvents.length;
  for (const n of NGRAM_NS) {
    if (n > len) continue;
    for (let start = 0; start + n <= len; start += 1) {
      const firstMidi = midiOf(bassEvents[start]);
      if (firstMidi === null) continue;
      const parts = [];
      const offsets = [0];
      let ok = true;
      for (let k = start + 1; k < start + n; k += 1) {
        const prev = bassEvents[k - 1];
        const cur = bassEvents[k];
        const semi = semiOf(cur, prev);
        const dia = diaOf(cur, prev);
        const bucket = bucketOf(cur);
        const midi = midiOf(cur);
        if (!inDomain(semi, dia, bucket) || midi === null) {
          ok = false;
          break;
        }
        parts.push(`${semi},${dia},${bucket}`);
        offsets.push(midi - firstMidi);
      }
      if (!ok) continue;
      out.push({
        n,
        startSeq: start,
        token: parts.join(';'),
        bassSeq: offsets.join(','),
      });
    }
  }
  out.sort((a, b) => (a.startSeq - b.startSeq) || (b.n - a.n));
  return out;
}
