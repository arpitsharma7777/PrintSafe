import type { Job, RawJob } from "../types";

/**
 * Normalizes raw backend job data to match the frontend Job schema.
 */
export const normalizeJob = (rawJob: RawJob): Job => {
  return {
    id: rawJob.id,
    session_id: rawJob.session_id,
    file_name: rawJob.original_filename,
    storage_key: rawJob.storage_key,
    file_size: Number(rawJob.file_size_bytes),
    page_count:
      typeof rawJob.page_count === "number" && rawJob.page_count > 0
        ? rawJob.page_count
        : null,
    status: rawJob.status as Job["status"],
    failure_reason: rawJob.failure_reason,
    created_at: rawJob.created_at,
    updated_at: rawJob.updated_at || rawJob.created_at,
  };
};
