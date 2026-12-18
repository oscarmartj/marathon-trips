-- Task 19.3: accent- and case-insensitive search in the panel ("Fernandez" finds "Fernández").
-- unaccent is in the standard contrib distribution (the rule of 0001) and is a trusted extension since PostgreSQL 13, so
-- the database owner (mt_owner, not a superuser) can create it.
CREATE EXTENSION IF NOT EXISTS unaccent;

-- unaccent(text) is only STABLE (it reads the default dictionary through search_path). With the dictionary named and
-- schema-qualified the result depends on the input alone, so the wrapper is IMMUTABLE and could back an expression index
-- later. No index now: every search is bounded and one agency's rows are few.
CREATE FUNCTION public.mt_fold(text) RETURNS text
    LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
    AS $$ SELECT lower(public.unaccent('public.unaccent'::regdictionary, $1)) $$;

REVOKE ALL ON FUNCTION public.mt_fold(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mt_fold(text) TO mt_app;
