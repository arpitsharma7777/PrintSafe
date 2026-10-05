import { create } from "zustand";
import type { Operator, Shop } from "../types";

interface AuthState {
  token: string | null;
  operator: Operator | null;
  shop: Shop | null;
  isLoading: boolean;
  setAuth: (payload: { token: string; operator: Operator; shop: Shop }) => void;
  setShop: (shop: Shop) => void;
  clearAuth: () => void;
  hydrate: () => Promise<void>;
  logout: () => Promise<void>;
}

const TOKEN_KEY = "printsafe_token";
const OPERATOR_KEY = "printsafe_operator";
const SHOP_KEY = "printsafe_shop";

export const useAuthStore = create<AuthState>((set, get) => ({
  token: localStorage.getItem(TOKEN_KEY),
  operator: JSON.parse(localStorage.getItem(OPERATOR_KEY) || "null"),
  shop: JSON.parse(localStorage.getItem(SHOP_KEY) || "null"),
  isLoading: false,

  setAuth: ({ token, operator, shop }) => {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(OPERATOR_KEY, JSON.stringify(operator));
    localStorage.setItem(SHOP_KEY, JSON.stringify(shop));
    set({ token, operator, shop });
  },

  setShop: (shop) => {
    localStorage.setItem(SHOP_KEY, JSON.stringify(shop));
    set({ shop });
  },

  clearAuth: () => {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(OPERATOR_KEY);
    localStorage.removeItem(SHOP_KEY);
    set({ token: null, operator: null, shop: null });
  },

  hydrate: async () => {
    const token = get().token || localStorage.getItem(TOKEN_KEY);
    if (!token) return;

    set({ isLoading: true });
    try {
      const { apiClient } = await import("../lib/apiClient");
      const response = await apiClient.get<{
        data: { operator: Operator; shop: Shop };
      }>("/auth/me");
      const { operator, shop } = response.data.data;
      localStorage.setItem(OPERATOR_KEY, JSON.stringify(operator));
      localStorage.setItem(SHOP_KEY, JSON.stringify(shop));
      set({ token, operator, shop, isLoading: false });
    } catch {
      get().clearAuth();
      set({ isLoading: false });
    }
  },

  logout: async () => {
    try {
      const { apiClient } = await import("../lib/apiClient");
      await apiClient.post("/auth/logout");
    } catch {
      // ignore network errors on logout
    }
    get().clearAuth();
  },
}));
