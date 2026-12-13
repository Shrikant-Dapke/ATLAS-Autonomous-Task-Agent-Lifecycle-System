"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { AtlasApiClient } from "@/lib/api-client";
import { dedupeOneShotAction } from "@/lib/auth-dedup";

function VerifyEmailInner() {
  const searchParams = useSearchParams();
  const api = useMemo(() => new AtlasApiClient(), []);
  const tokenParam = searchParams.get("token") ?? "";

  const [token, setToken] = useState(tokenParam);
  const [status, setStatus] = useState<"idle" | "verifying" | "done" | "error">("idle");
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!tokenParam) return;
    let cancelled = false;
    setStatus("verifying");
    void dedupeOneShotAction(`verify-email:${tokenParam}`, () =>
      api.verifyEmail({ token: tokenParam }),
    )
      .then((user) => {
        if (!cancelled) {
          setStatus("done");
          setMessage(`Email ${user.email} verified successfully.`);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setStatus("error");
          setMessage(err instanceof Error ? err.message : "Verification failed.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [api, tokenParam]);

  const handleManualVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatus("verifying");
    try {
      const user = await api.verifyEmail({ token });
      setStatus("done");
      setMessage(`Email ${user.email} verified successfully.`);
    } catch (err) {
      setStatus("error");
      setMessage(err instanceof Error ? err.message : "Verification failed.");
    }
  };

  return (
    <main className="mx-auto max-w-md px-6 py-16 space-y-6">
      <h1 className="text-xl font-semibold text-white">Verify Email</h1>
      {message && (
        <p
          className={`rounded-lg border p-3 text-sm ${
            status === "done"
              ? "border-emerald-700 bg-emerald-950/60 text-emerald-200"
              : "border-rose-700 bg-rose-950/60 text-rose-200"
          }`}
        >
          {message}
        </p>
      )}
      <form onSubmit={handleManualVerify} className="space-y-4">
        <input
          type="text"
          required
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="Verification token"
          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm"
        />
        <button
          type="submit"
          disabled={status === "verifying"}
          className="rounded-lg bg-cyan-500 px-4 py-2 text-sm font-semibold text-slate-950"
        >
          {status === "verifying" ? "Verifying..." : "Verify Email"}
        </button>
      </form>
      <Link href="/" className="block text-sm text-cyan-400 hover:underline">
        Back to ATLAS
      </Link>
    </main>
  );
}

export default function VerifyEmailPage() {
  return (
    <Suspense fallback={<main className="p-10 text-sm text-slate-400">Loading...</main>}>
      <VerifyEmailInner />
    </Suspense>
  );
}
