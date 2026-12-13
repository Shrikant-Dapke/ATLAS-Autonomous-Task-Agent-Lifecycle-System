"use client";

import Link from "next/link";
import { FormEvent, useMemo, useState } from "react";
import { AtlasApiClient } from "@/lib/api-client";

export default function ForgotPasswordPage() {
  const api = useMemo(() => new AtlasApiClient(), []);
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const res = await api.forgotPassword({ email });
      setMessage(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed");
    }
  };

  return (
    <main className="mx-auto max-w-md px-6 py-16 space-y-6">
      <h1 className="text-xl font-semibold text-white">Reset Your Password</h1>
      {message && (
        <p className="rounded-lg border border-emerald-700 bg-emerald-950/60 p-3 text-sm text-emerald-200">
          {message}
        </p>
      )}
      {error && (
        <p className="rounded-lg border border-rose-700 bg-rose-950/60 p-3 text-sm text-rose-200">
          {error}
        </p>
      )}
      <form onSubmit={handleSubmit} className="space-y-4">
        <input
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@example.com"
          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm"
        />
        <button
          type="submit"
          className="rounded-lg bg-cyan-500 px-4 py-2 text-sm font-semibold text-slate-950"
        >
          Send Reset Link
        </button>
      </form>
      <Link href="/" className="block text-sm text-cyan-400 hover:underline">
        Back to ATLAS
      </Link>
    </main>
  );
}
