"use client";

import { FormEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import type {
  DataClassification,
  KnowledgeDocumentItem,
} from "@atlas/shared-types";
import { useToast } from "@/components/shell";
import {
  ConfirmDialog,
  EmptyState,
  ErrorState,
  HashChip,
  LoadingState,
  Pagination,
} from "@/components/ui";
import { useAuth } from "@/lib/auth-context";
import { formatDateTime } from "@/lib/format";
import { useApiResource } from "@/lib/use-api-resource";
import {
  ClassificationBadge,
  EmbeddingStatusBadge,
  IndexingStatusBadge,
} from "./MemoryBadge";

const DOC_PAGE_SIZE = 15;
const CHUNK_PAGE_SIZE = 10;
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const ACCEPTED_EXTENSIONS =
  ".md,.txt,.csv,.json,.pdf,.py,.ts,.tsx,.js,.jsx,.yaml,.yml,.toml,.sql,.sh,.html,.css,.xml";

const CLASSIFICATIONS: readonly DataClassification[] = [
  "public",
  "internal",
  "confidential",
  "local_private",
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function parseTags(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const clean = part.trim().toLowerCase();
    if (clean && clean.length <= 40 && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
    if (out.length >= 20) break;
  }
  return out;
}

export function KnowledgeDocumentsPanel({
  canWrite,
  canDelete,
  initialSelectedDocumentId,
  onMutated,
}: {
  canWrite: boolean;
  canDelete: boolean;
  initialSelectedDocumentId?: string | null;
  onMutated?: () => void;
}) {
  const { api, user, authedRequest } = useAuth();
  const { pushToast } = useToast();

  const fileInputId = useId();
  const uploadTitleId = useId();
  const uploadClassId = useId();
  const uploadTagsId = useId();
  const textTitleId = useId();
  const textFilenameId = useId();
  const textClassId = useId();
  const textTagsId = useId();
  const textBodyId = useId();
  const editTitleId = useId();
  const editClassId = useId();
  const editTagsId = useId();

  const [offset, setOffset] = useState(0);
  const [composerMode, setComposerMode] = useState<"none" | "upload" | "text">(
    "none",
  );
  const [selectedDocId, setSelectedDocId] = useState<string | null>(
    initialSelectedDocumentId ?? null,
  );
  const [chunkOffset, setChunkOffset] = useState(0);

  // Upload state
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadTitle, setUploadTitle] = useState("");
  const [uploadClass, setUploadClass] = useState<DataClassification>("internal");
  const [uploadTags, setUploadTags] = useState("");

  // Text paste state
  const [textTitle, setTextTitle] = useState("");
  const [textFilename, setTextFilename] = useState("notes.md");
  const [textClass, setTextClass] = useState<DataClassification>("internal");
  const [textTags, setTextTags] = useState("");
  const [textBody, setTextBody] = useState("");

  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submitRef = useRef(false);

  // Edit metadata state
  const [editingDoc, setEditingDoc] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editClass, setEditClass] = useState<DataClassification>("internal");
  const [editTags, setEditTags] = useState("");
  const [isSavingMeta, setIsSavingMeta] = useState(false);

  // Action states
  const [reindexingId, setReindexingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<KnowledgeDocumentItem | null>(
    null,
  );
  const [isDeleting, setIsDeleting] = useState(false);

  useEffect(() => {
    if (initialSelectedDocumentId) {
      setSelectedDocId(initialSelectedDocumentId);
      setChunkOffset(0);
    }
  }, [initialSelectedDocumentId]);

  const { data, error, isLoading, refetch } = useApiResource(
    (token) =>
      api.listKnowledgeDocuments(token, {
        limit: DOC_PAGE_SIZE,
        offset,
      }),
    [user?.id, offset],
    { enabled: Boolean(user?.id) },
  );

  // Poll automatically while any document is pending or actively indexing.
  const hasInFlightIndexing = useMemo(
    () =>
      Boolean(
        data?.items.some(
          (d) =>
            d.indexing_status === "pending" || d.indexing_status === "indexing",
        ),
      ),
    [data],
  );

  useEffect(() => {
    if (!hasInFlightIndexing) return;
    const timer = setInterval(() => {
      void refetch();
    }, 3000);
    return () => clearInterval(timer);
  }, [hasInFlightIndexing, refetch]);

  const selectedDoc = useMemo(
    () => data?.items.find((d) => d.id === selectedDocId) ?? null,
    [data, selectedDocId],
  );

  // Fetch chunks for selected document.
  const chunksResource = useApiResource(
    (token) =>
      api.listKnowledgeDocumentChunks(token, selectedDocId!, {
        limit: CHUNK_PAGE_SIZE,
        offset: chunkOffset,
      }),
    [user?.id, selectedDocId, chunkOffset, selectedDoc?.indexing_status],
    { enabled: Boolean(user?.id && selectedDocId) },
  );

  const handleUploadSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitRef.current || !canWrite) return;
    if (!uploadFile) {
      setFormError("Select a file to upload.");
      return;
    }
    if (uploadFile.size > MAX_UPLOAD_BYTES) {
      setFormError("File exceeds the 5 MiB upload limit.");
      return;
    }

    submitRef.current = true;
    setIsSubmitting(true);
    setFormError(null);
    try {
      const created = await authedRequest((token) =>
        api.uploadKnowledgeDocument(token, {
          file: uploadFile,
          title: uploadTitle.trim() || undefined,
          data_classification: uploadClass,
          tags: parseTags(uploadTags),
        }),
      );
      pushToast({
        tone: "success",
        title: "Document uploaded",
        description: `Status: ${created.indexing_status.replace(/_/g, " ")}`,
      });
      setUploadFile(null);
      setUploadTitle("");
      setUploadTags("");
      setComposerMode("none");
      setSelectedDocId(created.id);
      setChunkOffset(0);
      await refetch();
      onMutated?.();
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : "Failed to upload document.",
      );
    } finally {
      submitRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleTextSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitRef.current || !canWrite) return;
    if (!textTitle.trim() || !textBody.trim()) {
      setFormError("Both title and content are required.");
      return;
    }

    submitRef.current = true;
    setIsSubmitting(true);
    setFormError(null);
    try {
      const created = await authedRequest((token) =>
        api.createKnowledgeTextDocument(token, {
          title: textTitle.trim(),
          filename: textFilename.trim() || "notes.md",
          content: textBody,
          data_classification: textClass,
          tags: parseTags(textTags),
        }),
      );
      pushToast({
        tone: "success",
        title: "Document added",
        description: `Status: ${created.indexing_status.replace(/_/g, " ")}`,
      });
      setTextTitle("");
      setTextBody("");
      setTextTags("");
      setComposerMode("none");
      setSelectedDocId(created.id);
      setChunkOffset(0);
      await refetch();
      onMutated?.();
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : "Failed to create document.",
      );
    } finally {
      submitRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleReindex = async (doc: KnowledgeDocumentItem) => {
    if (!canWrite || reindexingId) return;
    setReindexingId(doc.id);
    try {
      const updated = await authedRequest((token) =>
        api.reindexKnowledgeDocument(token, doc.id),
      );
      pushToast({
        tone: "success",
        title: "Reindex triggered",
        description: `Status: ${updated.indexing_status.replace(/_/g, " ")}`,
      });
      await refetch();
      if (selectedDocId === doc.id) {
        await chunksResource.refetch();
      }
      onMutated?.();
    } catch (err) {
      pushToast({
        tone: "error",
        title: "Reindex failed",
        description: err instanceof Error ? err.message : "Please retry.",
      });
    } finally {
      setReindexingId(null);
    }
  };

  const handleSaveMeta = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedDoc || !canWrite || isSavingMeta) return;
    setIsSavingMeta(true);
    try {
      await authedRequest((token) =>
        api.updateKnowledgeDocument(token, selectedDoc.id, {
          title: editTitle.trim() || selectedDoc.title,
          data_classification: editClass,
          tags: parseTags(editTags),
        }),
      );
      pushToast({
        tone: "success",
        title: "Document updated",
        description:
          editClass === "confidential" || editClass === "local_private"
            ? "Sensitive classification enforces lexical-only local indexing."
            : "Metadata saved.",
      });
      setEditingDoc(false);
      await refetch();
      await chunksResource.refetch();
      onMutated?.();
    } catch (err) {
      pushToast({
        tone: "error",
        title: "Update failed",
        description: err instanceof Error ? err.message : "Please retry.",
      });
    } finally {
      setIsSavingMeta(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || !canDelete || isDeleting) return;
    setIsDeleting(true);
    try {
      await authedRequest((token) =>
        api.deleteKnowledgeDocument(token, deleteTarget.id),
      );
      pushToast({ tone: "success", title: "Document deleted" });
      if (selectedDocId === deleteTarget.id) {
        setSelectedDocId(null);
        setEditingDoc(false);
      }
      setDeleteTarget(null);
      await refetch();
      onMutated?.();
    } catch (err) {
      pushToast({
        tone: "error",
        title: "Delete failed",
        description: err instanceof Error ? err.message : "Please retry.",
      });
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Action Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-4 py-3">
        <div className="text-xs text-[var(--atlas-text-secondary)]">
          Supports UTF-8 Markdown, TXT, CSV, JSON, code files, and bounded PDFs
          (up to 5 MiB). Verified with SHA-256 before chunking.
        </div>
        {canWrite && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setFormError(null);
                setComposerMode((m) => (m === "upload" ? "none" : "upload"));
              }}
              className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                composerMode === "upload"
                  ? "border-[var(--atlas-accent-primary)] bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]"
                  : "border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] text-[var(--atlas-text-primary)] hover:border-[var(--atlas-accent-primary)]/40"
              }`}
            >
              Upload File
            </button>
            <button
              type="button"
              onClick={() => {
                setFormError(null);
                setComposerMode((m) => (m === "text" ? "none" : "text"));
              }}
              className="rounded-lg bg-[var(--atlas-accent-primary)] px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:brightness-110 atlas-on-accent"
            >
              + Paste Text
            </button>
          </div>
        )}
      </div>

      {/* Upload File Form */}
      {composerMode === "upload" && canWrite && (
        <form
          onSubmit={(e) => void handleUploadSubmit(e)}
          aria-label="Upload knowledge document"
          className="space-y-3 rounded-2xl border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-bg-surface)] p-5"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[var(--atlas-text-primary)]">
              Upload Document File
            </h3>
            <button
              type="button"
              onClick={() => setComposerMode("none")}
              className="text-xs text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)]"
            >
              Cancel
            </button>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label
                htmlFor={fileInputId}
                className="mb-1 block text-xs font-medium text-[var(--atlas-text-secondary)]"
              >
                File (max 5 MiB)
              </label>
              <input
                id={fileInputId}
                type="file"
                accept={ACCEPTED_EXTENSIONS}
                onChange={(e) => {
                  const nextFile = e.target.files?.[0] ?? null;
                  setUploadFile(nextFile);
                  setFormError(null);
                }}
                className="w-full rounded-lg border border-dashed border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-xs text-[var(--atlas-text-primary)] file:mr-3 file:rounded file:border-0 file:bg-[var(--atlas-bg-elevated)] file:px-2.5 file:py-1 file:text-xs file:font-medium file:text-[var(--atlas-text-primary)]"
              />
            </div>

            <div>
              <label
                htmlFor={uploadTitleId}
                className="mb-1 block text-xs font-medium text-[var(--atlas-text-secondary)]"
              >
                Title (optional)
              </label>
              <input
                id={uploadTitleId}
                type="text"
                maxLength={200}
                value={uploadTitle}
                onChange={(e) => setUploadTitle(e.target.value)}
                placeholder="Defaults to filename"
                className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-1.5 text-sm text-[var(--atlas-text-primary)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor={uploadClassId}
                className="mb-1 block text-xs font-medium text-[var(--atlas-text-secondary)]"
              >
                Classification
              </label>
              <select
                id={uploadClassId}
                value={uploadClass}
                onChange={(e) =>
                  setUploadClass(e.target.value as DataClassification)
                }
                className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-1.5 text-sm text-[var(--atlas-text-primary)]"
              >
                {CLASSIFICATIONS.map((c) => (
                  <option key={c} value={c}>
                    {c.replace(/_/g, " ")}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-2">
              <label
                htmlFor={uploadTagsId}
                className="mb-1 block text-xs font-medium text-[var(--atlas-text-secondary)]"
              >
                Tags (comma-separated)
              </label>
              <input
                id={uploadTagsId}
                type="text"
                value={uploadTags}
                onChange={(e) => setUploadTags(e.target.value)}
                placeholder="runbook, security, api"
                className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-1.5 text-sm text-[var(--atlas-text-primary)]"
              />
            </div>
          </div>

          {formError && (
            <p role="alert" className="text-xs font-medium text-rose-600 dark:text-rose-400">
              {formError}
            </p>
          )}

          <div className="flex justify-end gap-2">
            <button
              type="submit"
              disabled={isSubmitting}
              className="rounded-lg bg-[var(--atlas-accent-primary)] px-4 py-1.5 text-xs font-semibold text-slate-950 transition hover:brightness-110 disabled:opacity-60 atlas-on-accent"
            >
              {isSubmitting ? "Uploading..." : "Upload & Index"}
            </button>
          </div>
        </form>
      )}

      {/* Paste Text Form */}
      {composerMode === "text" && canWrite && (
        <form
          onSubmit={(e) => void handleTextSubmit(e)}
          aria-label="Create text knowledge document"
          className="space-y-3 rounded-2xl border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-bg-surface)] p-5"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[var(--atlas-text-primary)]">
              Add Text / Markdown Document
            </h3>
            <button
              type="button"
              onClick={() => setComposerMode("none")}
              className="text-xs text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)]"
            >
              Cancel
            </button>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label
                htmlFor={textTitleId}
                className="mb-1 block text-xs font-medium text-[var(--atlas-text-secondary)]"
              >
                Title
              </label>
              <input
                id={textTitleId}
                type="text"
                maxLength={200}
                value={textTitle}
                onChange={(e) => setTextTitle(e.target.value)}
                placeholder="Deployment Runbook"
                className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-1.5 text-sm text-[var(--atlas-text-primary)]"
              />
            </div>

            <div>
              <label
                htmlFor={textFilenameId}
                className="mb-1 block text-xs font-medium text-[var(--atlas-text-secondary)]"
              >
                Filename
              </label>
              <input
                id={textFilenameId}
                type="text"
                maxLength={160}
                value={textFilename}
                onChange={(e) => setTextFilename(e.target.value)}
                className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-1.5 font-mono text-xs text-[var(--atlas-text-primary)]"
              />
            </div>

            <div>
              <label
                htmlFor={textClassId}
                className="mb-1 block text-xs font-medium text-[var(--atlas-text-secondary)]"
              >
                Classification
              </label>
              <select
                id={textClassId}
                value={textClass}
                onChange={(e) =>
                  setTextClass(e.target.value as DataClassification)
                }
                className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-1.5 text-sm text-[var(--atlas-text-primary)]"
              >
                {CLASSIFICATIONS.map((c) => (
                  <option key={c} value={c}>
                    {c.replace(/_/g, " ")}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label
              htmlFor={textTagsId}
              className="mb-1 block text-xs font-medium text-[var(--atlas-text-secondary)]"
            >
              Tags (comma-separated)
            </label>
            <input
              id={textTagsId}
              type="text"
              value={textTags}
              onChange={(e) => setTextTags(e.target.value)}
              placeholder="architecture, postgres"
              className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-1.5 text-sm text-[var(--atlas-text-primary)]"
            />
          </div>

          <div>
            <label
              htmlFor={textBodyId}
              className="mb-1 block text-xs font-medium text-[var(--atlas-text-secondary)]"
            >
              Document Content
            </label>
            <textarea
              id={textBodyId}
              rows={6}
              value={textBody}
              onChange={(e) => setTextBody(e.target.value)}
              placeholder="Paste Markdown, specs, notes, or runbook content..."
              className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 font-mono text-xs text-[var(--atlas-text-primary)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
            />
          </div>

          {formError && (
            <p role="alert" className="text-xs font-medium text-rose-600 dark:text-rose-400">
              {formError}
            </p>
          )}

          <div className="flex justify-end gap-2">
            <button
              type="submit"
              disabled={isSubmitting}
              className="rounded-lg bg-[var(--atlas-accent-primary)] px-4 py-1.5 text-xs font-semibold text-slate-950 transition hover:brightness-110 disabled:opacity-60 atlas-on-accent"
            >
              {isSubmitting ? "Saving..." : "Save & Index"}
            </button>
          </div>
        </form>
      )}

      {/* Main List + Chunk Viewer Grid */}
      {isLoading ? (
        <LoadingState label="Loading knowledge documents..." />
      ) : error ? (
        <ErrorState
          title="Could not load knowledge documents"
          error={error}
          onRetry={() => void refetch()}
        />
      ) : !data || data.items.length === 0 ? (
        <EmptyState
          title="No knowledge documents yet"
          description="Upload Markdown, PDF, CSV, JSON, or code files so ATLAS agents can cite them during mission planning."
          action={
            canWrite ? (
              <button
                type="button"
                onClick={() => setComposerMode("upload")}
                className="rounded-lg bg-[var(--atlas-accent-primary)] px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition hover:brightness-110 atlas-on-accent"
              >
                Upload File
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-12">
          {/* Document List */}
          <div className="min-w-0 space-y-3 lg:col-span-6">
            {data.items.map((doc) => {
              const active = doc.id === selectedDocId;
              return (
                <article
                  key={doc.id}
                  className={`min-w-0 rounded-2xl border p-4 transition ${
                    active
                      ? "border-[var(--atlas-accent-primary)]/60 bg-[var(--atlas-accent-primary-soft)]/30"
                      : "border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] hover:border-[var(--atlas-border-strong)]"
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedDocId(doc.id);
                        setChunkOffset(0);
                        setEditingDoc(false);
                      }}
                      className="min-w-0 flex-1 text-left"
                    >
                      <h3 className="text-sm font-semibold text-[var(--atlas-text-primary)] break-words hover:text-[var(--atlas-accent-primary)]">
                        {doc.title}
                      </h3>
                      <p className="mt-0.5 truncate font-mono text-[11px] text-[var(--atlas-text-muted)]">
                        {doc.filename} &middot; {formatBytes(doc.size_bytes)} &middot;{" "}
                        {doc.chunk_count} chunk{doc.chunk_count === 1 ? "" : "s"}
                      </p>
                    </button>
                    <IndexingStatusBadge status={doc.indexing_status} />
                  </div>

                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                    <ClassificationBadge
                      classification={doc.data_classification}
                    />
                    <span className="rounded-full border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-2 py-0.5 font-mono text-[10px] uppercase text-[var(--atlas-text-secondary)]">
                      {doc.source_type.replace(/_/g, " ")}
                    </span>
                    {doc.tags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded-md border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--atlas-text-muted)]"
                      >
                        #{tag}
                      </span>
                    ))}
                  </div>

                  {doc.error_message && (
                    <p className="mt-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-700 dark:text-rose-300">
                      {doc.error_message}
                    </p>
                  )}

                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--atlas-border-subtle)] pt-2">
                    <span className="font-mono text-[10px] text-[var(--atlas-text-muted)]">
                      {formatDateTime(doc.updated_at)}
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedDocId(doc.id);
                          setChunkOffset(0);
                          setEditingDoc(false);
                        }}
                        className="rounded-lg border border-[var(--atlas-border-strong)] px-2.5 py-1 text-[11px] font-medium text-[var(--atlas-text-primary)] hover:border-[var(--atlas-accent-primary)]/40"
                      >
                        View Chunks
                      </button>
                      {canWrite && (
                        <button
                          type="button"
                          disabled={reindexingId === doc.id}
                          onClick={() => void handleReindex(doc)}
                          className="rounded-lg border border-[var(--atlas-border-subtle)] px-2.5 py-1 text-[11px] text-[var(--atlas-text-secondary)] hover:border-[var(--atlas-border-strong)] hover:text-[var(--atlas-text-primary)] disabled:opacity-50"
                        >
                          {reindexingId === doc.id ? "Reindexing..." : "Reindex"}
                        </button>
                      )}
                      {canDelete && (
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(doc)}
                          className="rounded-lg border border-rose-500/35 px-2.5 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-500/10 dark:text-rose-300"
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}

            <Pagination
              total={data.total}
              limit={DOC_PAGE_SIZE}
              offset={offset}
              onPageChange={setOffset}
            />
          </div>

          {/* Document Detail & Chunk Viewer */}
          <div className="min-w-0 lg:col-span-6">
            {!selectedDoc ? (
              <div className="rounded-2xl border border-dashed border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)]/60 p-6 text-center text-xs text-[var(--atlas-text-muted)]">
                Select a document to inspect its SHA-256 checksum, metadata, and
                indexed chunks.
              </div>
            ) : (
              <section
                aria-label="Document Detail and Chunk Viewer"
                className="space-y-4 rounded-2xl border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] p-4 sm:p-5"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <h3 className="text-base font-semibold text-[var(--atlas-text-primary)] break-words">
                      {selectedDoc.title}
                    </h3>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--atlas-text-secondary)]">
                      <span className="font-mono">{selectedDoc.media_type}</span>
                      <span>&middot;</span>
                      <HashChip hash={selectedDoc.sha256} label="SHA-256" />
                    </div>
                  </div>
                  {canWrite && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditTitle(selectedDoc.title);
                        setEditClass(
                          CLASSIFICATIONS.includes(
                            selectedDoc.data_classification as DataClassification,
                          )
                            ? (selectedDoc.data_classification as DataClassification)
                            : "internal",
                        );
                        setEditTags(selectedDoc.tags.join(", "));
                        setEditingDoc((prev) => !prev);
                      }}
                      className="rounded-lg border border-[var(--atlas-border-strong)] px-2.5 py-1 text-xs font-medium text-[var(--atlas-text-primary)]"
                    >
                      {editingDoc ? "Close Edit" : "Edit Metadata"}
                    </button>
                  )}
                </div>

                {editingDoc && canWrite && (
                  <form
                    onSubmit={(e) => void handleSaveMeta(e)}
                    className="space-y-2.5 rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] p-3.5"
                  >
                    <div>
                      <label
                        htmlFor={editTitleId}
                        className="mb-1 block text-xs font-medium text-[var(--atlas-text-secondary)]"
                      >
                        Title
                      </label>
                      <input
                        id={editTitleId}
                        type="text"
                        value={editTitle}
                        onChange={(e) => setEditTitle(e.target.value)}
                        className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-2.5 py-1.5 text-xs text-[var(--atlas-text-primary)]"
                      />
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2">
                      <div>
                        <label
                          htmlFor={editClassId}
                          className="mb-1 block text-xs font-medium text-[var(--atlas-text-secondary)]"
                        >
                          Classification
                        </label>
                        <select
                          id={editClassId}
                          value={editClass}
                          onChange={(e) =>
                            setEditClass(e.target.value as DataClassification)
                          }
                          className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-2.5 py-1.5 text-xs text-[var(--atlas-text-primary)]"
                        >
                          {CLASSIFICATIONS.map((c) => (
                            <option key={c} value={c}>
                              {c.replace(/_/g, " ")}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label
                          htmlFor={editTagsId}
                          className="mb-1 block text-xs font-medium text-[var(--atlas-text-secondary)]"
                        >
                          Tags
                        </label>
                        <input
                          id={editTagsId}
                          type="text"
                          value={editTags}
                          onChange={(e) => setEditTags(e.target.value)}
                          className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-2.5 py-1.5 text-xs text-[var(--atlas-text-primary)]"
                        />
                      </div>
                    </div>
                    {(editClass === "confidential" ||
                      editClass === "local_private") && (
                      <p className="text-[11px] text-amber-700 dark:text-amber-300">
                        Escalating to {editClass.replace(/_/g, " ")} purges any
                        cloud embedding vectors for all chunks.
                      </p>
                    )}
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={isSavingMeta}
                        className="rounded-lg bg-[var(--atlas-accent-primary)] px-3 py-1 text-xs font-semibold text-slate-950 atlas-on-accent"
                      >
                        {isSavingMeta ? "Saving..." : "Save Metadata"}
                      </button>
                    </div>
                  </form>
                )}

                <div className="space-y-2">
                  <h4 className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]">
                    Indexed Chunks ({chunksResource.data?.total ?? selectedDoc.chunk_count})
                  </h4>

                  {chunksResource.isLoading ? (
                    <LoadingState label="Loading document chunks..." />
                  ) : chunksResource.error ? (
                    <ErrorState
                      title="Could not load chunks"
                      error={chunksResource.error}
                      onRetry={() => void chunksResource.refetch()}
                    />
                  ) : !chunksResource.data ||
                    chunksResource.data.items.length === 0 ? (
                    <p className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-3 py-3 text-xs text-[var(--atlas-text-muted)]">
                      No chunks indexed yet.
                    </p>
                  ) : (
                    <div className="space-y-2.5">
                      {chunksResource.data.items.map((chunk) => (
                        <div
                          key={chunk.id}
                          className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] p-3"
                        >
                          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5">
                            <span className="font-mono text-[10px] font-semibold text-[var(--atlas-accent-primary)]">
                              Chunk #{chunk.chunk_index} &middot;{" "}
                              {chunk.char_count} chars
                            </span>
                            <EmbeddingStatusBadge
                              status={chunk.embedding_status}
                            />
                          </div>
                          <p className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-[var(--atlas-text-secondary)]">
                            {chunk.content}
                          </p>
                        </div>
                      ))}
                      <Pagination
                        total={chunksResource.data.total}
                        limit={CHUNK_PAGE_SIZE}
                        offset={chunkOffset}
                        onPageChange={setChunkOffset}
                      />
                    </div>
                  )}
                </div>
              </section>
            )}
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete knowledge document?"
        description="This permanently removes the document file, all indexed chunks, and associated search vectors."
        confirmLabel="Delete Document"
        tone="danger"
        isSubmitting={isDeleting}
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => {
          if (!isDeleting) setDeleteTarget(null);
        }}
      />
    </div>
  );
}
