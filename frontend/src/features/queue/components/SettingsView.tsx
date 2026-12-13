import React, { useState } from "react";
import { Link } from "react-router-dom";
import type { Shop } from "../../../types";
import { useUpdateShopProfile, useUpdateShopSettings } from "../../shop/api/shop";
import { Card, CardContent, CardHeader, CardTitle } from "../../../components/ui/card";
import { Button } from "../../../components/ui/button";

interface SettingsViewProps {
  shop: Shop | undefined;
  onSetupComplete: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  shop,
  onSetupComplete,
}) => {
  const updateProfile = useUpdateShopProfile(shop?.slug);
  const updateSettings = useUpdateShopSettings(shop?.slug);

  const [name, setName] = useState(shop?.name || "");
  const [phone, setPhone] = useState(shop?.phone || "");
  const [address, setAddress] = useState(shop?.address || "");
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  const handleSaveProfile = (e: React.FormEvent) => {
    e.preventDefault();
    setSavedMsg(null);
    updateProfile.mutate(
      { name, phone, address },
      {
        onSuccess: () => setSavedMsg("Shop profile updated."),
        onError: () => setSavedMsg("Failed to update profile."),
      }
    );
  };

  if (!shop) {
    return (
      <Card className="border shadow-sm">
        <CardContent className="p-10 text-center text-sm text-slate-400">
          Load a shop to edit settings.
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4 max-w-2xl">
      {shop.settings?.onboardingPending && (
        <Card className="border shadow-sm">
          <CardHeader>
            <CardTitle>Set up your shop</CardTitle>
            <p className="text-sm text-slate-500">
              Save your display name and contact details below. You can finish setup before an administrator assigns a printer.
            </p>
          </CardHeader>
          <CardContent>
            <Button type="button" disabled={updateSettings.isPending || updateProfile.isPending}
              onClick={() => {
                setSavedMsg(null);
                updateSettings.mutate({ completeOnboarding: true }, {
                  onSuccess: onSetupComplete,
                  onError: () => setSavedMsg("Could not finish setup. Try again."),
                });
              }}>
              Finish setup
            </Button>
          </CardContent>
        </Card>
      )}
      {savedMsg && (
        <div className="text-xs font-bold text-emerald-600 bg-emerald-50 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-900/30 rounded-xl px-4 py-2">
          {savedMsg}
        </div>
      )}

      <Card className="border shadow-sm">
        <CardHeader className="border-b">
          <CardTitle className="text-sm font-black uppercase tracking-wide">Shop Profile</CardTitle>
        </CardHeader>
        <CardContent className="p-5 space-y-4">
          <form onSubmit={handleSaveProfile} className="space-y-3">
            <div className="space-y-1">
              <label htmlFor="shop-display-name" className="text-[10px] font-extrabold text-slate-500 uppercase">Name</label>
              <input
                id="shop-display-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full h-9 px-3 border rounded-lg text-xs font-semibold bg-transparent outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[10px] font-extrabold text-slate-500 uppercase">Slug</label>
              <input
                value={shop.slug}
                disabled
                className="w-full h-9 px-3 border rounded-lg text-xs font-mono bg-slate-50 dark:bg-slate-900 text-slate-500"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[10px] font-extrabold text-slate-500 uppercase">Phone</label>
              <input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="w-full h-9 px-3 border rounded-lg text-xs font-semibold bg-transparent outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[10px] font-extrabold text-slate-500 uppercase">Address</label>
              <textarea
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                rows={3}
                className="w-full px-3 py-2 border rounded-lg text-xs font-semibold bg-transparent outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>
            <Button type="submit" disabled={updateProfile.isPending} className="text-xs font-bold">
              {updateProfile.isPending ? "Saving..." : "Save Profile"}
            </Button>
          </form>
        </CardContent>
      </Card>

      <Button asChild variant="outline"><Link to="?view=printers">Manage printers</Link></Button>
    </div>
  );
};
