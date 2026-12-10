import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Shield } from "lucide-react";
import { apiClient } from "../lib/apiClient";
import { useShopRegistrationMode } from "../features/shop/api/shop";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card";
import type { ApiResponse } from "../types";

const fields = [
  { name: "invitationCode", label: "Invitation code", type: "password", autoComplete: "off", maxLength: 80 },
  { name: "ownerName", label: "Owner name", type: "text", autoComplete: "name", maxLength: 100 },
  { name: "shopName", label: "Shop name", type: "text", autoComplete: "organization", maxLength: 100 },
  { name: "email", label: "Email address", type: "email", autoComplete: "email", maxLength: 255 },
  { name: "password", label: "Password", type: "password", autoComplete: "new-password", maxLength: 72 },
  { name: "confirmation", label: "Confirm password", type: "password", autoComplete: "new-password", maxLength: 72 },
] as const;

type Field = typeof fields[number]["name"];
type RegistrationInput = { ownerName: string; shopName: string; email: string; password: string };
type Challenge = { challengeId: string; expiresIn: number; resendAfter: number };
type PendingSignup = { input: RegistrationInput; challengeId: string; expiresIn: number; resendAfter: number; resendAt: number };

const responseOf = (error: unknown) => (error as { response?: { status: number; data?: { message?: string } } }).response;

export function RegisterShopPage() {
  const navigate = useNavigate();
  const availability = useShopRegistrationMode();
  const invitationRequired = availability.data?.mode === "invite";
  const registrationOpen = invitationRequired || availability.data?.mode === "public";
  const emailVerification = availability.data?.requiresEmailVerification === true;
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [error, setError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const [pending, setPending] = useState<PendingSignup>();
  const [resendReady, setResendReady] = useState(false);

  useEffect(() => {
    if (!pending) return;
    const timer = window.setTimeout(() => setResendReady(true), Math.max(0, pending.resendAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [pending]);

  async function requestCode(input: RegistrationInput) {
    const { data } = await apiClient.post<ApiResponse<Challenge>>("/auth/register/code", { email: input.email });
    const { challengeId, expiresIn, resendAfter } = data.data;
    setResendReady(false);
    setPending({ input, challengeId, expiresIn, resendAfter, resendAt: Date.now() + resendAfter * 1000 });
  }

  async function finishRegistration(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || !pending || !emailVerification) return;
    const otp = String(new FormData(event.currentTarget).get("otp") ?? "").trim();
    if (!/^\d{8}$/.test(otp)) {
      setError("Enter the eight-digit code from your email.");
      return;
    }
    setSubmitting(true);
    setError(undefined);
    try {
      await apiClient.post("/auth/register", { ...pending.input, challengeId: pending.challengeId, otp });
      setPending(undefined);
      navigate("/login", { replace: true, state: { emailVerified: true } });
    } catch (err) {
      setError(responseOf(err)?.data?.message ?? "Verification could not be completed. Try again or request a new code.");
    } finally {
      setSubmitting(false);
    }
  }

  async function resendCode() {
    if (submitting || !pending || !resendReady || !emailVerification) return;
    setSubmitting(true);
    setError(undefined);
    try {
      await requestCode(pending.input);
    } catch (err) {
      setError(responseOf(err)?.data?.message ?? "A new code could not be requested. Try again later.");
    } finally {
      setSubmitting(false);
    }
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting || !registrationOpen) return;
    const form = new FormData(event.currentTarget);
    const value = (field: Field) => String(form.get(field) ?? "");
    const invitationCode = value("invitationCode").trim();
    const ownerName = value("ownerName").trim();
    const shopName = value("shopName").trim();
    const email = value("email").trim();
    const password = value("password");
    const issues: Partial<Record<Field, string>> = {};
    if (invitationRequired && !/^[A-Za-z0-9_-]{43}$/.test(invitationCode)) {
      issues.invitationCode = "Enter the code your administrator provided.";
    }
    if (!ownerName) issues.ownerName = "Enter your name.";
    if (!shopName) issues.shopName = "Enter your shop name.";
    if (!/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email)) issues.email = "Enter a valid email address.";
    if ([...password].length < 12 || new TextEncoder().encode(password).length > 72 || !password.trim()) {
      issues.password = "Use at least 12 characters and at most 72 UTF-8 bytes.";
    }
    if (value("confirmation") !== password || !value("confirmation")) issues.confirmation = "Confirm your password.";
    setErrors(issues);
    setError(undefined);
    if (Object.keys(issues).length) return;
    setSubmitting(true);
    try {
      const input = { ownerName, shopName, email, password };
      if (emailVerification) {
        await requestCode(input);
      } else {
        await apiClient.post("/auth/register", { ...input, ...(invitationRequired && { invitationCode }) });
        navigate("/login", { replace: true, state: { shopRegistered: true } });
      }
    } catch (err) {
      const response = responseOf(err);
      if (response?.status === 409) setErrors({ email: response.data?.message ?? "An account already uses this email." });
      else if (invitationRequired && response?.status === 403) {
        setErrors({ invitationCode: response.data?.message ?? "Check your invitation and email." });
      }
      else setError(response?.data?.message ?? (emailVerification ? "The email code could not be requested. Try again later." : "Registration failed. Try again."));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-8 font-sans dark:bg-slate-950 sm:py-12">
      <div className="mx-auto w-full max-w-lg">
        <div className="mb-5 flex items-center justify-center gap-2 font-extrabold text-blue-600">
          <Shield aria-hidden="true" className="h-6 w-6" /> PrintSafe
        </div>
        <Card className="border shadow-md">
          <CardHeader className="border-b">
            <CardTitle><h1 className="text-lg font-bold">Register your shop</h1></CardTitle>
            {invitationRequired && <p className="text-sm text-slate-500">Use the invitation code and email your administrator approved.</p>}
          </CardHeader>
          <CardContent className="p-5 sm:p-6">
            {availability.isPending ? <p role="status">Checking registration availability…</p> :
              availability.isError ? <div role="alert" className="text-sm">Registration is temporarily unavailable.{" "}
                <button type="button" className="underline" onClick={() => void availability.refetch()}>Retry</button>
              </div> :
              !registrationOpen ? <p role="status" className="text-sm">Shop registration is currently closed.</p> :
              emailVerification && pending ? (
                <form key={pending.challengeId} method="post" onSubmit={finishRegistration} className="space-y-4">
                  <p role="status" className="text-sm">Check {pending.input.email} for an eight-digit code. It expires in {pending.expiresIn / 60} minutes.</p>
                  <label htmlFor="registration-otp" className="block text-sm font-semibold">Email verification code</label>
                  <input id="registration-otp" name="otp" inputMode="numeric" autoComplete="one-time-code"
                    disabled={submitting} required maxLength={8} className="h-10 w-full rounded-lg border bg-transparent px-3 text-sm" />
                  {error && <p role="alert" className="text-sm text-rose-600 dark:text-rose-400">{error}</p>}
                  <Button type="submit" disabled={submitting} className="w-full">{submitting ? "Verifying…" : "Verify and register"}</Button>
                  <div className="flex flex-wrap gap-3 text-sm">
                    <button type="button" disabled={submitting || !resendReady} onClick={() => void resendCode()} className="underline disabled:no-underline">
                      {resendReady ? "Resend code" : `Resend after ${pending.resendAfter} seconds`}
                    </button>
                    <button type="button" disabled={submitting} onClick={() => { setPending(undefined); setError(undefined); }} className="underline">Use a different email</button>
                  </div>
                </form>
              ) : (
                <form method="post" noValidate onSubmit={handleSubmit} className="space-y-4">
                  <fieldset disabled={submitting} className="grid gap-4 sm:grid-cols-2">
                    {fields.filter(field => invitationRequired || field.name !== "invitationCode").map(({ label, ...field }) => (
                      <div key={field.name} className={field.name === "invitationCode" || field.name === "email" ? "sm:col-span-2" : ""}>
                        <label htmlFor={field.name} className="mb-1 block text-sm font-semibold">{label}</label>
                        <input {...field} id={field.name} required
                          aria-invalid={!!errors[field.name]} aria-describedby={errors[field.name] ? `${field.name}-error` : undefined}
                          className="h-10 w-full rounded-lg border bg-transparent px-3 text-sm focus-visible:outline-2 focus-visible:outline-blue-600" />
                        {errors[field.name] && <p role="alert" id={`${field.name}-error`} className="mt-1 text-xs text-rose-600 dark:text-rose-400">{errors[field.name]}</p>}
                      </div>
                    ))}
                  </fieldset>
                  {error && <p role="alert" className="text-sm text-rose-600 dark:text-rose-400">{error}</p>}
                  <Button type="submit" disabled={submitting} className="w-full">
                    {submitting ? "Please wait…" : emailVerification ? "Send verification code" : "Register shop"}
                  </Button>
                </form>
              )}
            <Link to="/login" className="mt-5 block text-center text-sm font-semibold text-blue-600 underline">Back to operator login</Link>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
