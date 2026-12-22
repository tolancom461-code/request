-- DB-002. Read-only TiDB plan checks. Select the intended database first.
-- Sample keys only. Compare the same values before and after an index change.
SELECT DATABASE() AS db_name, VERSION() AS db_version;

SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, IS_VISIBLE,
       GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS key_columns
FROM information_schema.STATISTICS
WHERE TABLE_SCHEMA = DATABASE()
  AND INDEX_NAME IN ('hist_lines_source_code_doc_idx', 'hist_docs_date_number_id_idx',
                     'audit_logs_time_id_idx', 'requests_status_updated_id_idx')
GROUP BY TABLE_NAME, INDEX_NAME, NON_UNIQUE, IS_VISIBLE
ORDER BY TABLE_NAME, INDEX_NAME;

-- Purchase candidates. The application still verifies identities and units.
EXPLAIN FORMAT='brief'
SELECT l.id, l.source_code, l.source_name, l.source_unit, l.quantity, l.unit_cost,
       l.source_row, l.tax_label, l.reference, l.document_id
FROM historical_document_lines l
LEFT JOIN historical_documents d ON d.id = l.document_id
WHERE l.quantity > 0 AND l.source_code IN ('sample-1', 'sample-2', 'sample-3')
  AND d.kind = 'purchase' AND d.source_status IN ('أمر شراء', 'مقفل') AND d.id IS NOT NULL;

-- First page including line counts. Also test with a single kind when relevant.
EXPLAIN FORMAT='brief'
SELECT d.*, COALESCE(l.c, 0) AS line_count
FROM historical_documents d
LEFT JOIN (
    SELECT document_id, COUNT(*) AS c FROM historical_document_lines GROUP BY document_id
) l ON l.document_id = d.id
ORDER BY d.document_date DESC, d.number DESC, d.id DESC LIMIT 15;

EXPLAIN FORMAT='brief'
SELECT * FROM audit_logs ORDER BY occurred_at DESC, id DESC LIMIT 15;

-- All-branch inbox. A restricted inbox may prefer the existing branch/status key.
EXPLAIN FORMAT='brief'
SELECT id, branch_id, created_by_user_id, request_number, approved_at, created_at,
       status, fulfillment_kind, warehouse_run_id, row_version
FROM requests
WHERE status = 'pending_approval'
ORDER BY updated_at DESC, id DESC LIMIT 15;
