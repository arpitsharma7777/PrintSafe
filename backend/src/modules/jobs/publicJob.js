function publicJob({
  id, session_id, original_filename, file_size_bytes, page_count, status, created_at, updated_at,
}) {
  return { id, session_id, original_filename, file_size_bytes, page_count, status, created_at, updated_at };
}

module.exports = publicJob;
