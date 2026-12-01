-- Partimento Lens corpus v4 — 3 views (contract §3.3).
-- Search / cite-check / doctor read these views, never ad-hoc joins.

-- 1) The only retrieval + citation entry point: one row per bass event.
CREATE VIEW v_bass_current AS
SELECT b.bass_event_id, b.score_id, b.seq, b.onset_q, b.dur_q, b.midi, b.degree,
       b.interval_semi, b.interval_dia, b.direction, b.metric_weight, b.metric_bucket,
       b.figure, b.figure_kind, b.figures_within_json,
       b.canonical_key_strict, b.canonical_key_loose,
       sc.key_label, sc.figure_density, sc.bass_conflict,
       s.slug AS source_slug, s.title AS source_title, s.trust,
       l.locator_id, l.book_page, l.pdf_page, l.anchor_label, l.resolve_state
FROM bass_event b
JOIN score  sc ON sc.score_id = b.score_id
JOIN source s  ON s.source_id = sc.source_id
LEFT JOIN locator l ON l.locator_id = sc.locator_id;

-- 2) Voice trajectories (prep/res audit; doctor uses it).
CREATE VIEW v_voice AS
SELECT n.score_id, n.voice_id, n.staff, n.onset_q, n.dur_q, n.midi,
       LAG(n.midi)  OVER w AS prev_midi,
       LEAD(n.midi) OVER w AS next_midi
FROM note_event n WHERE n.is_rest = 0
WINDOW w AS (PARTITION BY n.score_id, n.voice_id ORDER BY n.onset_q, n.midi);

-- 3) Example <-> provenance reconciliation (doctor / cite-check).
CREATE VIEW v_backlink AS
SELECT sc.score_id, sc.content_hash, s.slug AS source_slug, s.kind AS source_kind,
       l.locator_id, l.kind AS locator_kind, l.book_page, l.pdf_page, l.resolve_state,
       (l.kind = 'synthetic') AS is_synthetic,
       (l.kind = 'book_page' AND l.slug IS NOT NULL) AS has_book_cite
FROM score sc JOIN source s ON s.source_id = sc.source_id
LEFT JOIN locator l ON l.locator_id = sc.locator_id;
