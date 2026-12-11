import React, { useState } from "react";
import type { Shop } from "../../../types";
import type { DiscoveredPrinter } from "../api/jobs";
import { useUpdateShopProfile, useUpdateShopSettings } from "../../shop/api/shop";
import { Card, CardContent, CardHeader, CardTitle } from "../../../components/ui/card";
import { Button } from "../../../components/ui/button";

interface SettingsViewProps {
  shop: Shop | undefined;
  printers: DiscoveredPrinter[];
  cloudDisabled: boolean;
  browserPrinting?: boolean;
  windowsHelper?: boolean;
  selectedPrinter: string;
  onPrinterChange: (e: React.ChangeEvent<HTMLSelectElement>) => void;
  onSetupComplete: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  shop,
  printers,
  cloudDisabled,
  browserPrinting,
  windowsHelper,
  selectedPrinter,
  onPrinterChange,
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

  const handleSavePrinter = () => {
    setSavedMsg(null);
    updateSettings.mutate(
      { preferredPrinter: selectedPrinter || null },
      {
        onSuccess: () => setSavedMsg("Preferred printer saved."),
        onError: () => setSavedMsg("Failed to save preferred printer."),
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

      <Card className="border shadow-sm">
        <CardHeader className="border-b">
          <CardTitle className="text-sm font-black uppercase tracking-wide">
            Print Preferences
          </CardTitle>
        </CardHeader>
        <CardContent className="p-5 space-y-4">
          {browserPrinting ? <p className="text-sm text-slate-500">
            {windowsHelper ? "Pair the Windows helper and choose a printer in the PDF Preview Dialog."
              : "Choose a printer installed on this computer from the browser print dialog."}
          </p> : <>
          <div className="space-y-1">
            <label htmlFor="preferred-printer" className="text-[10px] font-extrabold text-slate-500 uppercase">
              Preferred Printer
            </label>
            <select
              id="preferred-printer"
              value={selectedPrinter}
              onChange={onPrinterChange}
              disabled={!printers.length}
              className="w-full h-9 px-2 border rounded-lg text-xs font-bold bg-transparent outline-none"
            >
              {printers.length === 0 ? (
                <option value="">No authorized printer available</option>
              ) : (
                printers.map((p) => (
                  <option key={p.name} value={p.name}>
                    {p.name} {p.status === "DEFAULT" ? "(Default)" : ""}
                  </option>
                ))
              )}
            </select>
          </div>
          {!printers.length && <p className="text-sm text-slate-500">
            {cloudDisabled ? "Physical printing is disabled on this service. Uploads and previews remain available." : "Printer setup required. Ask an administrator to authorize a printer or check the assigned printer."}
          </p>}
          <Button
            onClick={handleSavePrinter}
            disabled={updateSettings.isPending || !selectedPrinter}
            className="text-xs font-bold"
          >
            {updateSettings.isPending ? "Saving..." : "Save Preferred Printer"}
          </Button>
          </>}
        </CardContent>
      </Card>
    </div>
  );
};
