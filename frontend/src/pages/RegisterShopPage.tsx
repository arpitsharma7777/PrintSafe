import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Shield } from "lucide-react";
import { apiClient } from "../lib/apiClient";
import { useShopRegistrationMode } from "../features/shop/api/shop";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card";

const fields = [
  { name: "invitationCode", label: "Invitation code", type: "password", autoComplete: "off", maxLength: 80 },
  { name: "ownerName", label: "Owner name", type: "text", autoComplete: "name", maxLength: 100 },
  { name: "shopName", label: "Shop name", type: "text", autoComplete: "organization", maxLength: 100 },
  { name: "email", label: "Email address", type: "email", autoComplete: "email", maxLength: 255 },
  { name: "password", label: "Password", type: "password", autoComplete: "new-password", maxLength: 72 },
  { name: "confirmation", label: "Confirm password", type: "password", autoComplete: "new-password", maxLength: 72 },
] as const;

type Field = typeof fields[number]["name"];

export function RegisterShopPage() {
  const navigate = useNavigate();
  const availability = useShopRegistrationMode();
  const invitationRequired = availability.data === "invite";
  const registrationOpen = invitationRequired || availability.data === "public";
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [error, setError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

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
      await apiClient.post("/auth/register", {
        ownerName, shopName, email, password, ...(invitationRequired && { invitationCode }),
      });
      navigate("/login", { replace: true, state: { shopRegistered: true } });
    } catch (err) {
      const response = (err as { response?: { status: number; data?: { message?: string } } }).response;
      if (response?.status === 409) setErrors({ email: response.data?.message ?? "An account already uses this email." });
      else if (invitationRequired && response?.status === 403) {
        setErrors({ invitationCode: response.data?.message ?? "Check your invitation and email." });
      }
      else setError(response?.data?.message ?? "Registration failed. Try again.");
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
              !registrationOpen ? <p role="status" className="text-sm">Shop registration is currently closed.</p> : (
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
                  <Button type="submit" disabled={submitting} className="w-full">{submitting ? "Registering…" : "Register shop"}</Button>
                </form>
              )}
            <Link to="/login" className="mt-5 block text-center text-sm font-semibold text-blue-600 underline">Back to operator login</Link>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
