import { create } from "zustand";
import type { Operator, Shop } from "../types";

interface AuthState {
  token: string | null;
  operator: Operator | null;
  shop: Shop | null;
  isLoading: boolean;
  identityVerified: boolean;
  setAuth: (payload: { token: string; operator: Operator; shop: Shop }) => void;
  setShop: (shop: Shop) => void;
  clearAuth: () => void;
  hydrate: () => Promise<void>;
  logout: () => Promise<void>;
}

const TOKEN_KEY = "printsafe_token";
const OPERATOR_KEY = "printsafe_operator";
const SHOP_KEY = "printsafe_shop";

function readIdentity<T>(key: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(key) || "null");
  } catch {
    return null;
  }
}

export const useAuthStore = create<AuthState>((set, get) => ({
  token: localStorage.getItem(TOKEN_KEY),
  operator: readIdentity<Operator>(OPERATOR_KEY),
  shop: readIdentity<Shop>(SHOP_KEY),
  isLoading: false,
  identityVerified: false,

  setAuth: ({ token, operator, shop }) => {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(OPERATOR_KEY, JSON.stringify(operator));
    localStorage.setItem(SHOP_KEY, JSON.stringify(shop));
    set({ token, operator, shop, isLoading: false, identityVerified: true });
  },

  setShop: (shop) => {
    localStorage.setItem(SHOP_KEY, JSON.stringify(shop));
    set({ shop });
  },

  clearAuth: () => {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(OPERATOR_KEY);
    localStorage.removeItem(SHOP_KEY);
    set({ token: null, operator: null, shop: null, isLoading: false, identityVerified: false });
  },

  hydrate: async () => {
    const { token, isLoading } = get();
    if (!token || isLoading) return;

    set({ isLoading: true });
    try {
      const { apiClient } = await import("../lib/apiClient");
      const response = await apiClient.get<{
        data: { operator: Operator; shop: Shop };
      }>("/auth/me");
      const { operator, shop } = response.data.data;
      if (get().token !== token) return;
      if (!operator || !shop?.slug || operator.shop_id !== shop.id) {
        get().clearAuth();
        return;
      }
      get().setAuth({ token, operator, shop });
    } catch {
      if (get().token === token) get().clearAuth();
    }
  },

  logout: async () => {
    const { token } = get();
    try {
      const { apiClient } = await import("../lib/apiClient");
      await apiClient.post("/auth/logout");
    } catch {
      // ignore network errors on logout
    }
    if (get().token === token) get().clearAuth();
  },
}));
