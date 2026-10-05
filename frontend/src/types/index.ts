export type JobStatus = "PENDING" | "PRINTING" | "PRINTED" | "DELETED" | "FAILED";
export type SessionStatus = "ACTIVE" | "EXPIRED" | "CLOSED";

export interface Session {
  id: string;
  shop_id?: string;
  status: SessionStatus;
  expires_at: string;
  closed_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface Job {
  id: string;
  session_id: string;
  file_name: string;
  storage_key: string;
  file_size: number;
  page_count: number | null;
  status: JobStatus;
  failure_reason?: string;
  created_at: string;
  updated_at: string;
}

export interface Shop {
  id: string;
  name: string;
  slug: string;
  phone?: string | null;
  address?: string | null;
  is_active: boolean;
  settings?: {
    preferredPrinter?: string | null;
    [key: string]: unknown;
  };
  created_at?: string;
  updated_at?: string;
}

export interface Operator {
  id: string;
  shop_id: string;
  email: string;
  name?: string | null;
}

export interface AuthSession {
  token: string;
  operator: Operator;
  shop: Shop;
}

export interface ApiResponse<T> {
  success: boolean;
  message: string;
  data: T;
}

export interface RawJob {
  id: string;
  session_id: string;
  original_filename: string;
  storage_key: string;
  mime_type: string;
  file_size_bytes: string | number;
  status: string;
  page_count?: number | null;
  failure_reason?: string;
  created_at: string;
  updated_at?: string;
  printed_at?: string | null;
  deleted_at?: string | null;
  failed_at?: string | null;
}

export interface HistoryJob extends Job {
  session_id: string;
  printed_at?: string | null;
  deleted_at?: string | null;
  failed_at?: string | null;
}
