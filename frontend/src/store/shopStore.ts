import { create } from "zustand";
import type { Shop } from "../types";

interface ShopState {
  slug: string | null;
  shop: Shop | null;
  isLoading: boolean;
  setShopContext: (slug: string, shop: Shop | null) => void;
  clearShop: () => void;
}

export const useShopStore = create<ShopState>((set) => ({
  slug: null,
  shop: null,
  isLoading: false,
  setShopContext: (slug, shop) => set({ slug, shop }),
  clearShop: () => set({ slug: null, shop: null }),
}));
