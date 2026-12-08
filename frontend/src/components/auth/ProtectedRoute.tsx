import React, { useEffect } from "react";
import { Navigate, Outlet, useLocation, useParams } from "react-router-dom";
import { useAuthStore } from "../../store/authStore";

export const ProtectedRoute: React.FC = () => {
  const location = useLocation();
  const { shopSlug } = useParams();
  const shop = useAuthStore(s => s.session?.shop);
  const status = useAuthStore(s => s.status);
  const hydrate = useAuthStore(s => s.hydrate);

  useEffect(() => {
    if (status === "initial") void hydrate();
  }, [status, hydrate]);

  if (status === "anonymous") {
    const next = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/login?next=${next}`} replace />;
  }

  if (status === "unavailable") {
    return (
      <div role="alert" className="min-h-screen flex items-center justify-center gap-3 text-sm">
        Could not verify your operator session.
        <button className="underline" onClick={() => void hydrate()}>Retry</button>
      </div>
    );
  }

  if (!shop) {
    return (
      <div className="min-h-screen flex items-center justify-center text-sm text-slate-400 font-sans">
        Checking session...
      </div>
    );
  }

  if (shopSlug !== shop.slug) {
    return <Navigate to={`/dashboard/${encodeURIComponent(shop.slug)}${location.search}`} replace />;
  }

  return <Outlet />;
};
