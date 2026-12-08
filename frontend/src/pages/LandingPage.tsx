import React from "react";
import { Link } from "react-router-dom";
import { Printer, Shield, Scan, CloudUpload, Trash2, CheckCircle2, QrCode } from "lucide-react";

export const LandingPage: React.FC = () => {
  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col font-sans">
      {/* Navigation Header */}
      <header className="w-full px-6 py-4 flex items-center justify-between border-b bg-white dark:bg-slate-900 shadow-sm sticky top-0 z-50">
        <div className="flex items-center gap-2">
          <Shield className="h-6 w-6 text-blue-600 dark:text-blue-450" />
          <span className="font-extrabold text-xl tracking-tight bg-gradient-to-r from-blue-600 to-indigo-600 bg-clip-text text-transparent">
            PrintSafe
          </span>
        </div>

        {/* Center Nav Links */}
        <nav className="hidden md:flex items-center gap-8 text-sm font-semibold text-slate-600 dark:text-slate-350">
          <a href="#features" className="hover:text-blue-600 transition-colors">Features</a>
          <a href="#how-it-works" className="hover:text-blue-600 transition-colors">How It Works</a>
          <a href="#pricing" className="hover:text-blue-600 transition-colors">Pricing</a>
          <a href="#about" className="hover:text-blue-600 transition-colors">About</a>
        </nav>

        {/* Right Action */}
        <Link to="/login">
          <button className="px-4 py-2 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-850 rounded-xl text-sm font-bold shadow-sm transition-all duration-200">
            Shop Login
          </button>
        </Link>
      </header>

      {/* Hero Section */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-6 py-12 md:py-20 grid md:grid-cols-2 gap-12 items-center">
        {/* Left Copy */}
        <div className="space-y-6 text-left">
          <h1 className="text-4xl md:text-5xl font-black tracking-tight leading-tight uppercase">
            Print <br />
            <span className="bg-gradient-to-r from-blue-600 to-indigo-600 bg-clip-text text-transparent">
              With Trust
            </span>
          </h1>
          <p className="text-base md:text-lg text-slate-500 dark:text-slate-400 max-w-md leading-relaxed">
            A secure, real-time print document transfer system with automatic file deletion. Send documents directly from your device to any print shop queue instantly.
          </p>

          <div className="flex flex-col sm:flex-row gap-3 pt-2">
            <Link to="/login" className="inline-flex">
              <button className="w-full sm:w-auto px-6 py-3 bg-blue-600 hover:bg-blue-500 text-white rounded-xl font-bold shadow-md flex items-center justify-center gap-2 transition-all duration-250">
                <Scan className="h-4 w-4" />
                Scan QR to Upload
              </button>
            </Link>
            <Link to="/login" className="inline-flex">
              <button className="w-full sm:w-auto px-6 py-3 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-850 rounded-xl font-bold shadow-sm transition-all duration-250">
                Operator Login
              </button>
            </Link>
          </div>
        </div>

        {/* Right Illustration Mockup */}
        <div className="flex justify-center items-center">
          <div className="relative w-full max-w-[340px] aspect-[4/3] bg-white dark:bg-slate-900 border rounded-3xl p-6 shadow-xl flex flex-col justify-between overflow-hidden">
            <div className="absolute top-0 right-0 w-32 h-32 bg-blue-150/10 dark:bg-blue-900/10 rounded-full blur-2xl" />
            <div className="flex justify-between items-center border-b pb-4">
              <div className="flex items-center gap-2">
                <div className="h-3 w-3 bg-red-400 rounded-full" />
                <div className="h-3 w-3 bg-yellow-400 rounded-full" />
                <div className="h-3 w-3 bg-green-400 rounded-full" />
              </div>
              <span className="text-[10px] text-slate-400 font-mono">printsafe.secure</span>
            </div>

            <div className="flex-1 flex flex-col justify-center items-center py-6 space-y-4">
              <div className="p-4 bg-blue-50 dark:bg-blue-950/20 text-blue-600 rounded-2xl border border-blue-100 dark:border-blue-900/30 shadow-sm relative">
                <Printer className="h-12 w-12" />
                <div className="absolute -bottom-2 -right-2 p-1.5 bg-emerald-500 text-white rounded-full">
                  <CheckCircle2 className="h-4 w-4" />
                </div>
              </div>
              <div className="text-center space-y-1">
                <span className="text-xs font-bold block text-slate-700 dark:text-slate-350">Device Scan Linked</span>
                <span className="text-[10px] text-slate-400 block font-mono">Session: #A12X-F9K2</span>
              </div>
            </div>

            <div className="border-t pt-4 text-center text-[10px] text-slate-400">
              🔒 Ephemeral Sandbox Storage Active
            </div>
          </div>
        </div>
      </main>

      {/* How It Works Section */}
      <section id="how-it-works" className="w-full bg-white dark:bg-slate-900 py-16 border-t">
        <div className="max-w-5xl mx-auto px-6 text-center space-y-12">
          <div className="space-y-2">
            <h2 className="text-2xl font-black uppercase tracking-tight">How It Works</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">Easy four-step file transmission</p>
          </div>

          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-8 select-none">
            {/* Step 1 */}
            <div className="flex flex-col items-center text-center space-y-4 p-4 hover:scale-[1.02] transition-transform duration-200">
              <div className="h-12 w-12 bg-blue-50 dark:bg-blue-950/20 text-blue-600 rounded-full flex items-center justify-center font-bold text-lg border border-blue-100 dark:border-blue-900/30">
                1
              </div>
              <h3 className="font-bold text-sm">Scan QR</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                Scan the print shop's QR code on-site to open a secure link.
              </p>
            </div>

            {/* Step 2 */}
            <div className="flex flex-col items-center text-center space-y-4 p-4 hover:scale-[1.02] transition-transform duration-200">
              <div className="h-12 w-12 bg-blue-50 dark:bg-blue-950/20 text-blue-600 rounded-full flex items-center justify-center font-bold text-lg border border-blue-100 dark:border-blue-900/30">
                2
              </div>
              <h3 className="font-bold text-sm">Upload</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                Drag and drop or select your PDF document securely from your device.
              </p>
            </div>

            {/* Step 3 */}
            <div className="flex flex-col items-center text-center space-y-4 p-4 hover:scale-[1.02] transition-transform duration-200">
              <div className="h-12 w-12 bg-blue-50 dark:bg-blue-950/20 text-blue-600 rounded-full flex items-center justify-center font-bold text-lg border border-blue-100 dark:border-blue-900/30">
                3
              </div>
              <h3 className="font-bold text-sm">Print</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                The operator accepts and prints the document from the live queue.
              </p>
            </div>

            {/* Step 4 */}
            <div className="flex flex-col items-center text-center space-y-4 p-4 hover:scale-[1.02] transition-transform duration-200">
              <div className="h-12 w-12 bg-blue-50 dark:bg-blue-950/20 text-blue-600 rounded-full flex items-center justify-center font-bold text-lg border border-blue-100 dark:border-blue-900/30">
                4
              </div>
              <h3 className="font-bold text-sm">Auto Delete</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                File removal is scheduled after printing or expiry. Removal can take longer if cleanup needs to retry.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Security Feature Strip / Footer */}
      <footer id="features" className="w-full py-8 bg-slate-900 text-slate-400 text-xs border-t border-slate-800">
        <div className="max-w-5xl mx-auto px-6 flex flex-col md:flex-row items-center justify-between gap-6">
          {/* Highlights */}
          <div className="flex flex-wrap justify-center gap-6 md:gap-8">
            <div className="flex items-center gap-2">
              <QrCode className="h-4 w-4 text-blue-500" />
              <span>No Login for Users</span>
            </div>
            <div className="flex items-center gap-2">
              <Shield className="h-4 w-4 text-emerald-500" />
              <span>Secure & Private</span>
            </div>
            <div className="flex items-center gap-2">
              <CloudUpload className="h-4 w-4 text-indigo-500" />
              <span>Real-Time Updates</span>
            </div>
            <div className="flex items-center gap-2">
              <Trash2 className="h-4 w-4 text-rose-500" />
              <span>Auto Deletion</span>
            </div>
          </div>

          <span>© {new Date().getFullYear()} PrintSafe. All rights reserved.</span>
        </div>
      </footer>
    </div>
  );
};
