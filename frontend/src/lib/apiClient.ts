import axios, { type AxiosError, type InternalAxiosRequestConfig } from "axios";
import { useAuthStore } from "../store/authStore";
import type { ApiResponse, AuthSession } from "../types";

export const apiClient = axios.create({
  baseURL: import.meta.env.VITE_API_URL || "/api",
  timeout: 15000,
  withCredentials: true,
  headers: {
    "Content-Type": "application/json",
  },
});

const authenticatedRequests = new WeakMap<InternalAxiosRequestConfig, AuthSession>();
apiClient.interceptors.request.use((config) => {
  const { session } = useAuthStore.getState();
  if (session && config.url !== "/auth/login") authenticatedRequests.set(config, session);
  return config;
});

apiClient.interceptors.response.use(
  (response) => response,
  (error: AxiosError) => {
    const { session, clearAuth } = useAuthStore.getState();
    if (error.response?.status === 401 && session && error.config &&
        authenticatedRequests.get(error.config) === session) {
      clearAuth();
    }
    return Promise.reject(error);
  }
);

export async function readOperatorSession() {
  try {
    const response = await apiClient.get<ApiResponse<AuthSession>>("/auth/me");
    return response.data.data;
  } catch (error) {
    if (axios.isAxiosError(error) && error.response?.status === 401) return null;
    throw error;
  }
}
