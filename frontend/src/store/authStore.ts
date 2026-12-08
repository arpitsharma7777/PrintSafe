import { create } from "zustand";
import type { AuthSession } from "../types";

interface AuthState {
  session: AuthSession | null;
  status: "initial" | "checking" | "authenticated" | "anonymous" | "unavailable";
  setAuth: (session: AuthSession) => void;
  clearAuth: () => void;
  hydrate: () => Promise<void>;
  logout: () => Promise<void>;
}

try {
  // Remove credentials and identity cached by older builds.
  for (const key of ["printsafe_token", "printsafe_operator", "printsafe_shop"]) {
    localStorage.removeItem(key);
  }
} catch {
  // Cookie authentication also works when storage is unavailable.
}

export const useAuthStore = create<AuthState>((set, get) => ({
  session: null,
  status: "initial",

  setAuth: ({ operator, shop }) => {
    if (!operator || !shop?.slug || operator.shop_id !== shop.id) {
      throw new Error("Operator shop could not be verified");
    }
    set({ session: { operator, shop }, status: "authenticated" });
  },

  clearAuth: () => set({ session: null, status: "anonymous" }),

  hydrate: async () => {
    const { status } = get();
    if (status !== "initial" && status !== "unavailable") return;

    set({ status: "checking" });
    const attempt = get();
    try {
      const { readOperatorSession } = await import("../lib/apiClient");
      const session = await readOperatorSession();
      if (get() !== attempt) return;
      if (session) get().setAuth(session);
      else get().clearAuth();
    } catch {
      if (get() === attempt) set({ session: null, status: "unavailable" });
    }
  },

  logout: async () => {
    const { session } = get();
    const { apiClient } = await import("../lib/apiClient");
    await apiClient.post("/auth/logout");
    if (get().session === session) get().clearAuth();
  },
}));
