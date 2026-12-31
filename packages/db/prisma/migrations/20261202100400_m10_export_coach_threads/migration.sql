-- P10 (phase-10 plan §8.13 coach.json, §11.3): the data export's only path to the coach conversation text.
-- replay_worker never reads coach_messages.text/sentences or coach_threads' subject (P7's replay_worker.p7.sql, FIX-3 M8,
-- asserted by packages/db/test/m7.int.test.ts). EXPORT_BUILD runs as replay_worker, so this SECURITY DEFINER function
-- returns one member's threads (with their finished messages) one keyset page at a time, and only while that member has
-- a RUNNING data export. EXECUTE is granted to replay_worker by scripts/roles/replay_worker.p10.sql; PUBLIC has none.
-- Additive (a function only); no table changes.
CREATE OR REPLACE FUNCTION export_coach_threads(p_user_id bigint, p_after bigint, p_limit integer)
RETURNS TABLE (id bigint, ref text, kind text, "subjectKey" text, "gameRef" text, "createdAt" text, messages jsonb)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT t.id, t."referenceId"::text, t.kind::text, t."subjectKey"::text, g."referenceId"::text,
         to_char(t."createdAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
         (SELECT jsonb_agg(jsonb_build_object('role', m.role::text, 'kind', m.kind::text, 'text', m.text, 'sentences', m.sentences,
                                              'at', to_char(m."createdAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ORDER BY m.id)
            FROM coach_messages m WHERE m."threadId" = t.id AND m.status IN ('COMPLETE', 'FALLBACK'))
    FROM coach_threads t
    LEFT JOIN games g ON g.id = t."gameId"
   WHERE t."userId" = p_user_id
     AND t.id > p_after
     AND EXISTS (SELECT 1 FROM data_export_jobs e WHERE e."userId" = p_user_id AND e.status = 'RUNNING')
   ORDER BY t.id
   LIMIT LEAST(GREATEST(p_limit, 0), 500)
$$;
REVOKE ALL ON FUNCTION export_coach_threads(bigint, bigint, integer) FROM PUBLIC;
