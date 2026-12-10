import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../lib/apiClient";
import type { ApiResponse, Shop, AuthSession } from "../../../types";

export const useShopRegistrationMode = () => useQuery({
  queryKey: ["shop-registration-mode"],
  queryFn: async () => {
    const { data } = await apiClient.get<ApiResponse<{
      mode: "disabled" | "invite" | "public";
      requiresEmailVerification: boolean;
    }>>("/auth/register");
    return data.data;
  },
  retry: false,
  refetchOnWindowFocus: true,
});

export const useShopProfile = (shopSlug: string | undefined) => {
  return useQuery<Shop>({
    queryKey: ["shop", shopSlug],
    queryFn: async () => {
      if (!shopSlug) throw new Error("Shop slug is required");
      const response = await apiClient.get<ApiResponse<{ shop: Shop }>>(
        `/shops/${encodeURIComponent(shopSlug)}/operator-profile`
      );
      return response.data.data.shop;
    },
    enabled: !!shopSlug,
    retry: 1,
  });
};

export const useUpdateShopProfile = (shopSlug: string | undefined) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (payload: { name?: string; phone?: string; address?: string }) => {
      if (!shopSlug) throw new Error("Shop slug is required");
      const response = await apiClient.patch<ApiResponse<{ shop: Shop }>>(
        `/shops/${encodeURIComponent(shopSlug)}/profile`,
        payload
      );
      return response.data.data.shop;
    },
    onSuccess: (shop) => {
      queryClient.setQueryData(["shop", shopSlug], shop);
      queryClient.invalidateQueries({ queryKey: ["shop", shopSlug] });
    },
  });
};

export const useUpdateShopSettings = (shopSlug: string | undefined) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (payload: { preferredPrinter?: string | null; completeOnboarding?: true }) => {
      if (!shopSlug) throw new Error("Shop slug is required");
      const response = await apiClient.patch<ApiResponse<{ shop: Shop }>>(
        `/shops/${encodeURIComponent(shopSlug)}/settings`,
        payload
      );
      return response.data.data.shop;
    },
    onSuccess: (shop) => {
      queryClient.setQueryData(["shop", shopSlug], shop);
    },
  });
};

export const useLogin = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ email, password }: { email: string; password: string }) => {
      const response = await apiClient.post<ApiResponse<AuthSession>>("/auth/login", {
        email,
        password,
      });
      return response.data.data;
    },
    onSuccess: () => queryClient.clear(),
  });
};
