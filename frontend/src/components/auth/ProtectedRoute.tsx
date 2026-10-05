import React, { useEffect } from "react";
import { Navigate, Outlet, useLocation, useParams } from "react-router-dom";
import { useAuthStore } from "../../store/authStore";
import type { Operator, Shop } from "../../types";

export const ProtectedRoute: React.FC = () => {
  const location = useLocation();
  const token = useAuthStore((s: { token: string | null }) => s.token);
  const operator = useAuthStore((s: { operator: Operator | null }) => s.operator);
  const hydrate = useAuthStore((s: { hydrate: () => void }) => s.hydrate);
  const isLoading = useAuthStore((s: { isLoading: boolean }) => s.isLoading);

  useEffect(() => {
    if (token && !operator) {
      hydrate();
    }
  }, [token, operator, hydrate]);

  if (!token) {
    const next = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/login?next=${next}`} replace />;
  }

  if (!operator && isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center text-sm text-slate-400 font-sans">
        Checking session...
      </div>
    );
  }

  if (!operator) {
    const next = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/login?next=${next}`} replace />;
  }

  return <Outlet />;
};

export const ShopDashboardRedirect: React.FC = () => {
  const { shopSlug } = useParams<{ shopSlug?: string }>();
  const authShop = useAuthStore((s: { shop: Shop | null }) => s.shop);
  const defaultSlug =
    shopSlug ||
    authShop?.slug ||
    import.meta.env.VITE_DEFAULT_SHOP_SLUG ||
    "abc-digital-prints";

  return <Navigate to={`/dashboard/${defaultSlug}`} replace />;
};
