-- Match the original item codes before joining the historical purchase documents.
CREATE INDEX `hist_lines_source_code_doc_idx`
    ON `historical_document_lines` (`source_code`, `document_id`);

-- The last key in each ordered list is the stable tie breaker used by the API.
CREATE INDEX `hist_docs_date_number_id_idx`
    ON `historical_documents` (`document_date`, `number`, `id`);

CREATE INDEX `audit_logs_time_id_idx`
    ON `audit_logs` (`occurred_at`, `id`);

CREATE INDEX `requests_status_updated_id_idx`
    ON `requests` (`status`, `updated_at`, `id`);
