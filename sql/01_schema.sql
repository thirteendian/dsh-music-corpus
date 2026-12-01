-- Partimento Lens corpus v4 — canonical DDL (9 + 2 tables, 3 views in 02_views.sql)
-- Contract: docs/CONTRACT_V0.md v0.2 §3.  PRAGMA user_version = 4.
-- Provenance priority: source -> asset -> locator -> score; everything derived from
-- corpus/examples/<id>/ (directory packs are the only truth; this DB is disposable).
PRAGMA user_version = 4;

-- ============================================================
-- 1) source: a book / PDF / image / mscz / synthetic corpus item
-- ============================================================
CREATE TABLE source (
  source_id   TEXT PRIMARY KEY,
  slug        TEXT UNIQUE,                 -- citation key; NULL for synthetic
  kind        TEXT NOT NULL CHECK (kind IN ('book','pdf','image','mscz','synthetic')),
  status      TEXT NOT NULL CHECK (status IN
              ('raw','synthetic','parsed','reviewed','published')),
  title       TEXT NOT NULL,
  composer    TEXT,
  work        TEXT,
  trust       TEXT NOT NULL DEFAULT 'unknown' CHECK (trust IN
              ('primary_source','secondary','user_transcription','ai_omr','unknown')),
  rights      TEXT,
  notes       TEXT,
  meta_json   TEXT
);

-- ============================================================
-- 2) asset: one concrete file (sha256 reconciliation)
-- ============================================================
CREATE TABLE asset (
  asset_id    TEXT PRIMARY KEY,
  source_id   TEXT NOT NULL REFERENCES source(source_id) ON DELETE CASCADE,
  role        TEXT NOT NULL CHECK (role IN ('score','pdf','image','mscz')),
  path        TEXT,
  sha256      TEXT,
  bytes       INTEGER,
  page_no     INTEGER,
  pdf_page    INTEGER,
  status      TEXT NOT NULL DEFAULT 'raw' CHECK (status IN
              ('raw','parsed','reviewed','published','broken')),
  meta_json   TEXT
);
CREATE INDEX ix_asset_source ON asset(source_id);
CREATE INDEX ix_asset_sha ON asset(sha256);

-- ============================================================
-- 3) locator: the ONLY source of citations
-- ============================================================
CREATE TABLE locator (
  locator_id     TEXT PRIMARY KEY,
  text           TEXT UNIQUE,              -- machine form [[slug#pN]] (book cites)
  source_id      TEXT NOT NULL REFERENCES source(source_id) ON DELETE CASCADE,
  asset_id       TEXT REFERENCES asset(asset_id) ON DELETE SET NULL,
  kind           TEXT NOT NULL CHECK (kind IN
                  ('book_page','pdf_page','image_region','synthetic')),
  slug           TEXT,
  book_page      INTEGER,
  pdf_page       INTEGER,
  anchor_label   TEXT,
  anchor_sha256  TEXT,
  bbox_json      TEXT,
  resolve_state  TEXT NOT NULL DEFAULT 'ok' CHECK (resolve_state IN
                  ('ok','pending','missing')),
  notes          TEXT,
  CHECK ( (kind='book_page'   AND slug IS NOT NULL AND book_page IS NOT NULL)
       OR (kind='pdf_page'    AND pdf_page IS NOT NULL)
       OR (kind='image_region' AND bbox_json IS NOT NULL)
       OR (kind='synthetic'   AND slug IS NULL) )
);
CREATE INDEX ix_locator_source ON locator(source_id);
CREATE INDEX ix_locator_slug ON locator(slug, book_page);

-- INV3 structural enforcement: a source without slug can never own a book_page locator.
CREATE TRIGGER trg_locator_book_needs_slug BEFORE INSERT ON locator
WHEN NEW.kind = 'book_page'
 AND (SELECT slug FROM source WHERE source_id = NEW.source_id) IS NULL
BEGIN
  SELECT RAISE(ABORT, 'E_CITE_NO_SLUG: book_page locator requires source.slug');
END;

CREATE TRIGGER trg_locator_book_needs_slug_upd BEFORE UPDATE ON locator
WHEN NEW.kind = 'book_page'
 AND (SELECT slug FROM source WHERE source_id = NEW.source_id) IS NULL
BEGIN
  SELECT RAISE(ABORT, 'E_CITE_NO_SLUG: book_page locator requires source.slug');
END;

-- ============================================================
-- 4) score: one example pack (= example_id); built_at is DB-only metadata
-- ============================================================
CREATE TABLE score (
  score_id        TEXT PRIMARY KEY,
  source_id       TEXT NOT NULL REFERENCES source(source_id),
  locator_id      TEXT REFERENCES locator(locator_id),
  example_id      TEXT NOT NULL UNIQUE,
  content_hash    TEXT NOT NULL,           -- packHash: sha256(score bytes + '\n' + events bytes)
  key_label       TEXT,
  local_tonic_pc  INTEGER CHECK (local_tonic_pc BETWEEN 0 AND 11),
  mode            TEXT CHECK (mode IN ('major','minor')),
  beats_per_bar   INTEGER,
  beat_type       INTEGER,
  divisions       INTEGER,
  figure_density  TEXT CHECK (figure_density IN ('absent','sparse','explicit')),
  bass_conflict   INTEGER NOT NULL DEFAULT 0 CHECK (bass_conflict IN (0,1)),
  bass_voice      TEXT,
  builder_version TEXT,
  built_at        TEXT NOT NULL,           -- build wall clock; NEVER in events.jsonl
  meta_json       TEXT NOT NULL DEFAULT '{}'
);

-- ============================================================
-- 5) part: MusicXML <part> container
-- ============================================================
CREATE TABLE part (
  part_id     TEXT PRIMARY KEY,
  score_id    TEXT NOT NULL REFERENCES score(score_id) ON DELETE CASCADE,
  idx         INTEGER NOT NULL,
  name        TEXT,
  n_staves    INTEGER NOT NULL DEFAULT 1,
  role        TEXT CHECK (role IN ('bass','continuo','melody','solfeggio_melody','inner','unknown')),
  UNIQUE (score_id, idx)
);

-- ============================================================
-- 6) measure: bar container (attributes snapshot lives on score)
-- ============================================================
CREATE TABLE measure (
  score_id    TEXT NOT NULL REFERENCES score(score_id) ON DELETE CASCADE,
  bar         INTEGER NOT NULL,
  onset_q     REAL NOT NULL,
  dur_q       REAL,
  xml_number  TEXT,
  n_parts     INTEGER,
  PRIMARY KEY (score_id, bar)
);

-- ============================================================
-- 7) note_event: every sounding note materialized from the event pack
--    (bass events and slices each reference one row; prep/res is never guessed)
-- ============================================================
CREATE TABLE note_event (
  note_id     TEXT PRIMARY KEY,
  score_id    TEXT NOT NULL REFERENCES score(score_id) ON DELETE CASCADE,
  part_id     TEXT REFERENCES part(part_id) ON DELETE SET NULL,
  part_idx    INTEGER NOT NULL,
  voice_id    TEXT NOT NULL,
  staff       INTEGER NOT NULL DEFAULT 1,
  seq         INTEGER NOT NULL,
  onset_q     REAL NOT NULL,
  dur_q       REAL NOT NULL,
  pitch       TEXT NOT NULL,               -- 'C#4'
  midi        INTEGER NOT NULL,
  is_rest     INTEGER NOT NULL DEFAULT 0 CHECK (is_rest IN (0,1)),
  tie_start   INTEGER NOT NULL DEFAULT 0 CHECK (tie_start IN (0,1)),
  tie_stop    INTEGER NOT NULL DEFAULT 0 CHECK (tie_stop IN (0,1)),
  grace       INTEGER NOT NULL DEFAULT 0 CHECK (grace IN (0,1)),
  chord_seq   INTEGER,
  measure_idx INTEGER,
  beat_in_bar REAL,
  UNIQUE (score_id, seq)
);
CREATE INDEX ix_note_onset ON note_event(score_id, onset_q);
CREATE INDEX ix_note_voice ON note_event(score_id, voice_id, onset_q, midi);

-- ============================================================
-- 8) analysis_run: one derivation run per score (idempotent rebuild)
-- ============================================================
CREATE TABLE analysis_run (
  run_id         TEXT PRIMARY KEY,
  score_id       TEXT NOT NULL REFERENCES score(score_id) ON DELETE CASCADE,
  engine         TEXT NOT NULL,
  engine_version TEXT NOT NULL,
  params_json    TEXT NOT NULL DEFAULT '{}',
  params_hash    TEXT NOT NULL,
  input_hash     TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'ok' CHECK (status IN
                 ('running','ok','partial','failed','superseded')),
  started_at     TEXT NOT NULL,
  finished_at    TEXT,
  n_events       INTEGER,
  n_slices       INTEGER,
  UNIQUE (score_id, engine, engine_version, params_hash, input_hash)
);

-- ============================================================
-- 9) bass_event: materialized bass events + INV1 figure tri-state + INV2 signed intervals
-- ============================================================
CREATE TABLE bass_event (
  bass_event_id  TEXT PRIMARY KEY,
  score_id       TEXT NOT NULL REFERENCES score(score_id) ON DELETE CASCADE,
  seq            INTEGER NOT NULL,              -- 0-based sounding order
  measure_idx    INTEGER NOT NULL,
  beat_in_bar    REAL NOT NULL,
  onset_q        REAL NOT NULL,
  dur_q          REAL NOT NULL,
  note_id        TEXT NOT NULL REFERENCES note_event(note_id),
  midi           INTEGER NOT NULL,
  local_tonic_pc INTEGER NOT NULL CHECK (local_tonic_pc BETWEEN 0 AND 11),
  mode           TEXT NOT NULL CHECK (mode IN ('major','minor')),
  degree         INTEGER CHECK (degree BETWEEN 1 AND 7),
  interval_semi  INTEGER,                       -- signed, relative to previous bass event
  interval_dia   INTEGER,                       -- signed letter-step difference
  direction      TEXT CHECK (direction IN ('up','down','same')),
  metric_weight  REAL NOT NULL CHECK (metric_weight IN (0.25,0.5,0.75,1.0)),
  metric_bucket  INTEGER NOT NULL CHECK (metric_bucket BETWEEN 0 AND 3),
  moto           TEXT,                          -- always NULL this round
  figure         TEXT,                          -- NULL = absent; '' = empty <figure/>
  figure_kind    TEXT NOT NULL CHECK (figure_kind IN
                   ('absent','placeholder','single','accidental','compound','extended')),
  figure_extended INTEGER NOT NULL DEFAULT 0 CHECK (figure_extended IN (0,1)),
  figures_within_json TEXT NOT NULL DEFAULT '[]',
  cadence_context TEXT CHECK (cadence_context IS NULL
                    OR cadence_context IN ('half','authentic','plagal','deceptive')),
  clef           TEXT CHECK (clef IS NULL OR clef IN ('G2','F4','C3','C4')),
  canonical_key_strict TEXT NOT NULL,
  canonical_key_loose  TEXT NOT NULL,
  UNIQUE (score_id, seq),
  CHECK ( (figure_kind = 'absent') = (figure IS NULL) ),
  CHECK ( (figure_kind = 'placeholder') = (figure = '') ),
  CHECK ( (figure_kind IN ('single','accidental','compound','extended'))
          = (figure IS NOT NULL AND figure <> '') ),
  CHECK ( (direction IS NULL AND interval_semi IS NULL AND interval_dia IS NULL)
       OR (direction = 'up'   AND interval_semi > 0 AND interval_dia > 0)
       OR (direction = 'down' AND interval_semi < 0 AND interval_dia < 0)
       OR (direction = 'same' AND interval_semi = 0 AND interval_dia = 0) ),
  CHECK ( metric_bucket = CASE metric_weight
            WHEN 1.0 THEN 0 WHEN 0.75 THEN 1 WHEN 0.5 THEN 2 ELSE 3 END )
);
CREATE INDEX ix_bass_score_seq ON bass_event(score_id, seq);

-- ============================================================
-- 10) slice: upper voice vs. bass relation (one row per upper onset)
-- ============================================================
CREATE TABLE slice (
  slice_id       TEXT PRIMARY KEY,
  bass_event_id  TEXT NOT NULL REFERENCES bass_event(bass_event_id) ON DELETE CASCADE,
  score_id       TEXT NOT NULL REFERENCES score(score_id) ON DELETE CASCADE,
  offset_q       REAL NOT NULL,
  voice_id       TEXT NOT NULL,
  staff          INTEGER NOT NULL,
  note_id        TEXT NOT NULL REFERENCES note_event(note_id),
  midi           INTEGER NOT NULL,
  interval_semi  INTEGER NOT NULL CHECK (interval_semi BETWEEN 0 AND 11),
  interval_dia   INTEGER NOT NULL CHECK (interval_dia BETWEEN 0 AND 8),
  octaves        INTEGER NOT NULL CHECK (octaves BETWEEN 0 AND 10),
  compound       INTEGER NOT NULL CHECK (compound IN (0,1)),
  quality        TEXT NOT NULL CHECK (quality IN ('P','M','m','A','d')),
  consonance     TEXT NOT NULL CHECK (consonance IN ('perfect','imperfect','dissonant')),
  motion         TEXT CHECK (motion IS NULL
                    OR motion IN ('parallel','similar','contrary','oblique')),
  prev_interval_semi INTEGER,
  prev_interval_dia  INTEGER,
  dissonance_type TEXT CHECK (dissonance_type IS NULL
                    OR dissonance_type IN ('2-1','4-3','7-6','9-8','6-5','other')),
  prep_json      TEXT,
  res_json       TEXT,
  texture        TEXT NOT NULL DEFAULT 'two_voice',
  imitation_id   TEXT,
  UNIQUE (bass_event_id, voice_id, offset_q, note_id),
  CHECK ( compound = (octaves > 0) ),
  CHECK ( consonance = CASE WHEN interval_semi IN (0,7) THEN 'perfect'
                            WHEN interval_semi IN (3,4,8,9) THEN 'imperfect'
                            ELSE 'dissonant' END )
);
CREATE INDEX idx_slice_event ON slice(bass_event_id);

-- ============================================================
-- 11) ngram: build-time retrieval postings; token = 'Δsemi,Δdia,bucket'
-- ============================================================
CREATE TABLE ngram (
  ngram_id   INTEGER PRIMARY KEY,
  score_id   TEXT NOT NULL REFERENCES score(score_id) ON DELETE CASCADE,
  n          INTEGER NOT NULL CHECK (n BETWEEN 3 AND 6),
  start_seq  INTEGER NOT NULL,
  token      TEXT NOT NULL,
  bass_seq   TEXT NOT NULL,
  canonical_key_strict TEXT NOT NULL,
  canonical_key_loose  TEXT NOT NULL
);
CREATE INDEX idx_ngram_token ON ngram(n, token);
CREATE INDEX ix_ngram_score ON ngram(score_id, n, start_seq);
