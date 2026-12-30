-- Run once in the Supabase SQL Editor (Dashboard -> SQL Editor -> New query).
-- Creates pgvector document storage, similarity RPC, atomic daily quota RPC,
-- and the private Storage bucket for 24-hour user uploads.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS public.document_chunks (
    chunk_id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    doc_id TEXT NOT NULL,
    filename TEXT NOT NULL,
    source_path TEXT NOT NULL,
    title TEXT NOT NULL,
    heading_path TEXT NOT NULL,
    anchor TEXT,
    chunk_index INTEGER NOT NULL,
    token_count INTEGER NOT NULL,
    text TEXT NOT NULL,
    page_number INTEGER,
    char_start INTEGER,
    char_end INTEGER,
    uploaded_at TEXT NOT NULL,
    expires_at_ts BIGINT NOT NULL,
    content_hash TEXT,
    embedding vector(384) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_document_chunks_session
    ON public.document_chunks (session_id);

CREATE INDEX IF NOT EXISTS idx_document_chunks_session_doc
    ON public.document_chunks (session_id, doc_id);

CREATE INDEX IF NOT EXISTS idx_document_chunks_expires
    ON public.document_chunks (expires_at_ts);

ALTER TABLE public.document_chunks ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.match_document_chunks(
    query_embedding vector(384),
    p_session_id text,
    p_doc_ids text[] DEFAULT NULL,
    match_count int DEFAULT 10,
    now_ts bigint DEFAULT EXTRACT(EPOCH FROM NOW())::bigint
)
RETURNS TABLE (
    chunk_id text,
    doc_id text,
    source_path text,
    title text,
    heading_path text,
    anchor text,
    chunk_index integer,
    token_count integer,
    text text,
    page_number integer,
    char_start integer,
    char_end integer,
    similarity double precision
)
LANGUAGE sql
STABLE
AS $$
    SELECT
        dc.chunk_id,
        dc.doc_id,
        dc.source_path,
        dc.title,
        dc.heading_path,
        dc.anchor,
        dc.chunk_index,
        dc.token_count,
        dc.text,
        dc.page_number,
        dc.char_start,
        dc.char_end,
        1 - (dc.embedding <=> query_embedding) AS similarity
    FROM public.document_chunks dc
    WHERE dc.session_id = p_session_id
      AND dc.expires_at_ts >= now_ts
      AND (p_doc_ids IS NULL OR dc.doc_id = ANY(p_doc_ids))
    ORDER BY dc.embedding <=> query_embedding
    LIMIT GREATEST(match_count, 1);
$$;

CREATE TABLE IF NOT EXISTS public.daily_usage_caps (
    day TEXT NOT NULL,
    scope_key TEXT NOT NULL,
    questions INTEGER NOT NULL DEFAULT 0,
    uploads INTEGER NOT NULL DEFAULT 0,
    ocr_pages INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day, scope_key)
);

ALTER TABLE public.daily_usage_caps ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.consume_daily_quota(
    p_day text,
    p_ip text,
    p_metric text,
    p_amount int,
    p_per_ip_limit int,
    p_global_limit int
)
RETURNS TABLE (
    allowed boolean,
    scope text
)
LANGUAGE plpgsql
AS $$
DECLARE
    g_cur int;
    ip_cur int;
BEGIN
    DELETE FROM public.daily_usage_caps WHERE day < p_day;

    INSERT INTO public.daily_usage_caps (day, scope_key)
    VALUES (p_day, 'global'), (p_day, 'ip:' || p_ip)
    ON CONFLICT (day, scope_key) DO NOTHING;

    IF p_metric = 'questions' THEN
        SELECT questions INTO g_cur FROM public.daily_usage_caps WHERE day = p_day AND scope_key = 'global' FOR UPDATE;
        SELECT questions INTO ip_cur FROM public.daily_usage_caps WHERE day = p_day AND scope_key = 'ip:' || p_ip FOR UPDATE;
    ELSIF p_metric = 'uploads' THEN
        SELECT uploads INTO g_cur FROM public.daily_usage_caps WHERE day = p_day AND scope_key = 'global' FOR UPDATE;
        SELECT uploads INTO ip_cur FROM public.daily_usage_caps WHERE day = p_day AND scope_key = 'ip:' || p_ip FOR UPDATE;
    ELSIF p_metric = 'ocr_pages' THEN
        SELECT ocr_pages INTO g_cur FROM public.daily_usage_caps WHERE day = p_day AND scope_key = 'global' FOR UPDATE;
        SELECT ocr_pages INTO ip_cur FROM public.daily_usage_caps WHERE day = p_day AND scope_key = 'ip:' || p_ip FOR UPDATE;
    ELSE
        RAISE EXCEPTION 'Unsupported metric: %', p_metric;
    END IF;

    IF p_global_limit > 0 AND (g_cur + p_amount) > p_global_limit THEN
        RETURN QUERY SELECT false, 'global';
        RETURN;
    END IF;

    IF p_per_ip_limit > 0 AND (ip_cur + p_amount) > p_per_ip_limit THEN
        RETURN QUERY SELECT false, 'ip';
        RETURN;
    END IF;

    IF p_metric = 'questions' THEN
        UPDATE public.daily_usage_caps SET questions = questions + p_amount WHERE day = p_day AND scope_key IN ('global', 'ip:' || p_ip);
    ELSIF p_metric = 'uploads' THEN
        UPDATE public.daily_usage_caps SET uploads = uploads + p_amount WHERE day = p_day AND scope_key IN ('global', 'ip:' || p_ip);
    ELSE
        UPDATE public.daily_usage_caps SET ocr_pages = ocr_pages + p_amount WHERE day = p_day AND scope_key IN ('global', 'ip:' || p_ip);
    END IF;

    RETURN QUERY SELECT true, 'ok';
END;
$$;

INSERT INTO storage.buckets (id, name, public)
VALUES ('user_files', 'user_files', false)
ON CONFLICT (id) DO NOTHING;

GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL PRIVILEGES ON TABLE public.document_chunks TO service_role;
GRANT ALL PRIVILEGES ON TABLE public.daily_usage_caps TO service_role;
GRANT EXECUTE ON FUNCTION public.match_document_chunks(vector(384), text, text[], int, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.consume_daily_quota(text, text, text, int, int, int) TO service_role;
NOTIFY pgrst, 'reload schema';
