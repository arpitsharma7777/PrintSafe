import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../lib/apiClient";
import type { ApiResponse, Shop, AuthSession, Operator } from "../../../types";

export const useShopProfile = (shopSlug: string | undefined) => {
  return useQuery<Shop>({
    queryKey: ["shop", shopSlug],
    queryFn: async () => {
      if (!shopSlug) throw new Error("Shop slug is required");
      const response = await apiClient.get<ApiResponse<{ shop: Shop }>>(
        `/shops/${shopSlug}/profile`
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
      const response = await apiClient.patch<ApiResponse<{ shop: Shop }>>(
        `/shops/${shopSlug}/profile`,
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
    mutationFn: async (payload: { preferredPrinter?: string | null }) => {
      const response = await apiClient.patch<ApiResponse<{ shop: Shop }>>(
        `/shops/${shopSlug}/settings`,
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
    onSuccess: (data) => {
      localStorage.setItem("printsafe_token", data.token);
      localStorage.setItem("printsafe_operator", JSON.stringify(data.operator));
      localStorage.setItem("printsafe_shop", JSON.stringify(data.shop));
      queryClient.clear();
    },
  });
};

export const useLogout = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      await apiClient.post("/auth/logout");
    },
    onSettled: () => {
      localStorage.removeItem("printsafe_token");
      localStorage.removeItem("printsafe_operator");
      localStorage.removeItem("printsafe_shop");
      queryClient.clear();
    },
  });
};

export const useMe = () => {
  return useQuery<{ operator: Operator; shop: Shop }>({
    queryKey: ["auth", "me"],
    queryFn: async () => {
      const response = await apiClient.get<ApiResponse<{ operator: Operator; shop: Shop }>>(
        "/auth/me"
      );
      return response.data.data;
    },
    retry: false,
  });
};
