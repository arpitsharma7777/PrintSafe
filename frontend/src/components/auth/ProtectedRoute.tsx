import React, { useEffect } from "react";
import { Navigate, Outlet, useLocation, useParams } from "react-router-dom";
import { useAuthStore } from "../../store/authStore";

export const ProtectedRoute: React.FC = () => {
  const location = useLocation();
  const { shopSlug } = useParams();
  const token = useAuthStore(s => s.token);
  const operator = useAuthStore(s => s.operator);
  const shop = useAuthStore(s => s.shop);
  const hydrate = useAuthStore(s => s.hydrate);
  const identityVerified = useAuthStore(s => s.identityVerified);
  const hasIdentity = identityVerified && !!operator && !!shop?.slug && shop.id === operator.shop_id;

  useEffect(() => {
    if (token && !hasIdentity) void hydrate();
  }, [token, hasIdentity, hydrate]);

  if (!token) {
    const next = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/login?next=${next}`} replace />;
  }

  if (!hasIdentity) {
    return (
      <div className="min-h-screen flex items-center justify-center text-sm text-slate-400 font-sans">
        Checking session...
      </div>
    );
  }

  if (shopSlug !== shop.slug) {
    return <Navigate to={`/dashboard/${encodeURIComponent(shop.slug)}`} replace />;
  }

  return <Outlet />;
};

export const ShopDashboardRedirect: React.FC = () => {
  const slug = useAuthStore(s => s.shop?.slug);
  return <Navigate to={slug ? `/dashboard/${encodeURIComponent(slug)}` : "/login"} replace />;
};
