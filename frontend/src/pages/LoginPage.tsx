import React, { useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { Shield, LogIn } from "lucide-react";
import { useLogin, useShopRegistrationMode } from "../features/shop/api/shop";
import { useAuthStore } from "../store/authStore";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card";

export const LoginPage: React.FC = () => {
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const { state } = useLocation();
  const login = useLogin();
  const { data: registration } = useShopRegistrationMode();
  const setAuth = useAuthStore((s) => s.setAuth);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    try {
      const data = await login.mutateAsync({ email, password });
      setAuth(data);
      const dashboard = `/dashboard/${encodeURIComponent(data.shop.slug)}`;
      const next = search.get("next");
      navigate(next?.startsWith(dashboard + "?") ? dashboard + next.slice(dashboard.length) : dashboard, { replace: true });
    } catch (err) {
      const axiosError = err as { response?: { data?: { message?: string } } };
      setError(axiosError.response?.data?.message || "Login failed. Please try again.");
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center px-4 font-sans">
      <div className="w-full max-w-sm space-y-6">
        <div className="flex items-center justify-center gap-2">
          <Shield className="h-7 w-7 text-blue-600" />
          <span className="font-extrabold text-xl bg-gradient-to-r from-blue-600 to-indigo-600 bg-clip-text text-transparent">
            PrintSafe
          </span>
        </div>

        <Card className="border shadow-md">
          <CardHeader className="border-b text-center">
            <CardTitle className="text-base font-black uppercase tracking-wide flex items-center justify-center gap-2">
              <LogIn className="h-4 w-4" />
              Operator Login
            </CardTitle>
          </CardHeader>
          <CardContent className="p-6">
            {(state?.shopRegistered === true || state?.emailVerified === true) && (
              <p role="status" className="mb-4 text-sm text-emerald-700 dark:text-emerald-400">
                {state?.emailVerified ? "Email confirmed. Sign in to continue." : "Your shop is registered. Sign in to finish setup."}
              </p>
            )}
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="space-y-1">
                <label className="text-[10px] font-extrabold text-slate-500 uppercase">Email</label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  autoComplete="email"
                  className="w-full h-10 px-3 border rounded-lg text-sm font-semibold bg-transparent outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-extrabold text-slate-500 uppercase">
                  Password
                </label>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  autoComplete="current-password"
                  className="w-full h-10 px-3 border rounded-lg text-sm font-semibold bg-transparent outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>

              {error && (
                <div className="text-xs font-bold text-rose-600 bg-rose-50 dark:bg-rose-950/20 border border-rose-200 dark:border-rose-900/30 rounded-lg px-3 py-2">
                  {error}
                </div>
              )}

              <Button
                type="submit"
                disabled={login.isPending}
                className="w-full bg-blue-600 hover:bg-blue-500 text-white font-bold py-2.5 rounded-xl"
              >
                {login.isPending ? "Signing in..." : "Sign In"}
              </Button>
            </form>

            {(registration?.mode === "invite" || registration?.mode === "public") && (
              <Link to="/register" className="mt-4 block text-center text-sm font-semibold text-blue-600 underline">
                Register Your Shop
              </Link>
            )}

            <p className="text-[11px] text-slate-400 text-center mt-4">
              Customer uploads do not require login. Scan the shop QR to upload.
            </p>
          </CardContent>
        </Card>

        <div className="text-center">
          <Link to="/" className="text-xs font-bold text-slate-500 hover:text-slate-800">
            Back to home
          </Link>
        </div>
      </div>
    </div>
  );
};
