"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { AtlasApiClient } from "@/lib/api-client";

const STORAGE_KEY = "atlas_m1_tokens";

function GoogleCallbackInner() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const api = useMemo(() => new AtlasApiClient(), []);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const code = searchParams.get("code");
    const state = searchParams.get("state");
    if (!code || !state) {
      setError("Missing OAuth code or state parameter.");
      return;
    }

    void api
      .completeGoogleOAuth(code, state)
      .then((pair) => {
        window.localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({ accessToken: pair.access_token, refreshToken: pair.refresh_token }),
        );
        router.replace("/");
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : "Google sign-in failed.");
      });
  }, [api, router, searchParams]);

  return (
    <main className="mx-auto max-w-md px-6 py-16 space-y-4">
      <h1 className="text-xl font-semibold text-white">Completing Google Sign-In...</h1>
      {error ? (
        <div className="space-y-3">
          <p className="rounded-lg border border-rose-700 bg-rose-950/60 p-3 text-sm text-rose-200">
            {error}
          </p>
          <Link href="/" className="block text-sm text-cyan-400 hover:underline">
            Return to ATLAS
          </Link>
        </div>
      ) : (
        <p className="text-sm text-slate-400">Exchanging authorization code securely...</p>
      )}
    </main>
  );
}

export default function GoogleCallbackPage() {
  return (
    <Suspense fallback={<main className="p-10 text-sm text-slate-400">Loading...</main>}>
      <GoogleCallbackInner />
    </Suspense>
  );
}
