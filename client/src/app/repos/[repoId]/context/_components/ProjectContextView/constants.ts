/** Server-side cap for a context document (UTF-8 bytes); mirrors the PUT validation. */
export const MAX_DOC_BYTES = 65536;

/** Error codes of PUT /repos/:id/context/file that have a dedicated message (AC-14). */
export const SAVE_ERROR_CODES = [
  "invalid_context_path",
  "context_doc_not_found",
  "context_doc_too_large",
  "context_doc_not_editable",
  "invalid_context_content",
  "context_doc_write_failed",
] as const;

/** 409 code: the file changed on disk since it was loaded (AC-15). */
export const CONFLICT_CODE = "context_doc_conflict";

export const BYTES_PER_KIB = 1024;
