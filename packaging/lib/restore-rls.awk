# pg_restore SQL for a remote restore, filtered so table data loads in the
# same transaction as the drops. pg_dump leaves search_path empty and puts
# FORCE ROW LEVEL SECURITY in the pre-data section, before COPY. The table
# owner turns that off for the copy and turns it back on before post-data
# (indexes, foreign keys, triggers). A failure before COMMIT leaves the
# database unchanged.
function disable_rls() {
  print "SELECT pg_catalog.set_config('search_path', 'pg_catalog', false);"
  print "CREATE TEMP TABLE crok_restore_rls ("
  print "  nsp text,"
  print "  rel text,"
  print "  enabled boolean,"
  print "  forced boolean"
  print ") ON COMMIT DROP;"
  print "INSERT INTO crok_restore_rls"
  print "SELECT n.nspname, c.relname, c.relrowsecurity, c.relforcerowsecurity"
  print "FROM pg_catalog.pg_class c"
  print "JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace"
  print "WHERE c.relkind = 'r'"
  print "  AND n.nspname <> 'pg_catalog'"
  print "  AND n.nspname <> 'information_schema'"
  print "  AND (c.relrowsecurity OR c.relforcerowsecurity);"
  print "DO $crok_rls$"
  print "DECLARE r record;"
  print "BEGIN"
  print "  FOR r IN SELECT nsp, rel FROM crok_restore_rls LOOP"
  print "    EXECUTE pg_catalog.format('ALTER TABLE %I.%I NO FORCE ROW LEVEL SECURITY', r.nsp, r.rel);"
  print "    EXECUTE pg_catalog.format('ALTER TABLE %I.%I DISABLE ROW LEVEL SECURITY', r.nsp, r.rel);"
  print "    EXECUTE pg_catalog.format('ALTER TABLE %I.%I DISABLE TRIGGER ALL', r.nsp, r.rel);"
  print "  END LOOP;"
  print "END"
  print "$crok_rls$;"
}

function enable_rls() {
  print "DO $crok_rls$"
  print "DECLARE r record;"
  print "BEGIN"
  print "  FOR r IN SELECT nsp, rel, enabled, forced FROM crok_restore_rls LOOP"
  print "    EXECUTE pg_catalog.format('ALTER TABLE %I.%I ENABLE TRIGGER ALL', r.nsp, r.rel);"
  print "    IF r.enabled THEN"
  print "      EXECUTE pg_catalog.format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', r.nsp, r.rel);"
  print "    END IF;"
  print "    IF r.forced THEN"
  print "      EXECUTE pg_catalog.format('ALTER TABLE %I.%I FORCE ROW LEVEL SECURITY', r.nsp, r.rel);"
  print "    END IF;"
  print "  END LOOP;"
  print "  IF EXISTS ("
  print "    SELECT 1"
  print "    FROM crok_restore_rls saved"
  print "    JOIN pg_catalog.pg_class c ON c.relname = saved.rel"
  print "    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace AND n.nspname = saved.nsp"
  print "    WHERE (saved.forced AND NOT c.relforcerowsecurity)"
  print "       OR (saved.enabled AND NOT c.relrowsecurity)"
  print "  ) THEN"
  print "    RAISE EXCEPTION 'restore would commit with row security still off';"
  print "  END IF;"
  print "  IF EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE NOT convalidated) THEN"
  print "    RAISE EXCEPTION 'restore left an unvalidated constraint';"
  print "  END IF;"
  print "  IF EXISTS (SELECT 1 FROM pg_catalog.pg_index WHERE NOT indisvalid) THEN"
  print "    RAISE EXCEPTION 'restore left an invalid index';"
  print "  END IF;"
  print "END"
  print "$crok_rls$;"
  print "SELECT pg_catalog.set_config('search_path', '', false);"
}

function toc_type(line,   t) {
  if (match(line, /Type: [^;]+;/)) {
    t = substr(line, RSTART + 6, RLENGTH - 7)
    return t
  }
  return ""
}

function is_data_type(t) {
  return t == "TABLE DATA" || t == "SEQUENCE SET" || t == "BLOB" || t == "BLOBS" || t == "MATERIALIZED VIEW DATA"
}

{
  # crok cannot SET row_security off (that needs BYPASSRLS). The copy below
  # disables row security on the tables instead, inside this transaction.
  if ($0 ~ /^SET row_security = off;$/) next
  if (in_copy) {
    print
    if ($0 == "\\.") in_copy = 0
    next
  }
  t = toc_type($0)
  if (t != "") {
    if (is_data_type(t)) {
      if (t == "TABLE DATA" && !disabled) {
        disable_rls()
        disabled = 1
      }
      saw_data = 1
    } else if (saw_data && disabled && !enabled) {
      enable_rls()
      enabled = 1
    }
  }
  print
  if ($0 ~ /^COPY / && $0 ~ /FROM stdin;$/) in_copy = 1
}

END {
  if (disabled && !enabled) enable_rls()
}
