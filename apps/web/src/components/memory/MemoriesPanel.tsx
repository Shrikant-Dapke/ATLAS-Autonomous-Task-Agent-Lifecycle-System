"use client";

import Link from "next/link";
import { FormEvent, useId, useMemo, useRef, useState } from "react";
import type {
  DataClassification,
  MemoryItem,
  MemoryStatus,
  MemoryType,
} from "@atlas/shared-types";
import { useToast } from "@/components/shell";
import {
  ConfirmDialog,
  EmptyState,
  ErrorState,
  LoadingState,
  Pagination,
} from "@/components/ui";
import { useAuth } from "@/lib/auth-context";
import { formatDateTime } from "@/lib/format";
import { useApiResource } from "@/lib/use-api-resource";
import {
  ClassificationBadge,
  EmbeddingStatusBadge,
  MemoryStatusBadge,
  TrustLevelBadge,
} from "./MemoryBadge";

const PAGE_SIZE = 15;

const MEMORY_TYPES: readonly MemoryType[] = [
  "semantic",
  "preference",
  "procedural",
  "episodic",
  "conversational",
];

const MEMORY_STATUSES: readonly MemoryStatus[] = [
  "active",
  "proposed",
  "rejected",
  "archived",
  "expired",
];

const CLASSIFICATIONS: readonly DataClassification[] = [
  "public",
  "internal",
  "confidential",
  "local_private",
];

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

export function MemoriesPanel({
  canWrite,
  canDelete,
  onMutated,
}: {
  canWrite: boolean;
  canDelete: boolean;
  onMutated?: () => void;
}) {
  const { api, user, authedRequest } = useAuth();
  const { pushToast } = useToast();

  const searchId = useId();
  const typeFilterId = useId();
  const statusFilterId = useId();
  const classFilterId = useId();
  const formTitleId = useId();
  const formTypeId = useId();
  const formClassId = useId();
  const formContentId = useId();
  const formTagsId = useId();

  const [queryInput, setQueryInput] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState<MemoryType | "">("");
  const [statusFilter, setStatusFilter] = useState<MemoryStatus | "">("active");
  const [classFilter, setClassFilter] = useState<DataClassification | "">("");
  const [offset, setOffset] = useState(0);

  // Create / Edit drawer state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<MemoryItem | null>(null);
  const [formTitle, setFormTitle] = useState("");
  const [formType, setFormType] = useState<MemoryType>("semantic");
  const [formContent, setFormContent] = useState("");
  const [formClassification, setFormClassification] =
    useState<DataClassification>("internal");
  const [formTags, setFormTags] = useState("");
  const [formStatus, setFormStatus] = useState<"active" | "archived">("active");
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const savingRef = useRef(false);

  // Delete confirmation state
  const [deleteTarget, setDeleteTarget] = useState<MemoryItem | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const { data, error, isLoading, isRefreshing, refetch } = useApiResource(
    (token) =>
      api.listMemories(token, {
        q: appliedQuery || undefined,
        memory_type: typeFilter || undefined,
        status: statusFilter || undefined,
        data_classification: classFilter || undefined,
        limit: PAGE_SIZE,
        offset,
      }),
    [user?.id, appliedQuery, typeFilter, statusFilter, classFilter, offset],
    { enabled: Boolean(user?.id) },
  );

  const privacyWarning = useMemo(
    () =>
      formClassification === "confidential" ||
      formClassification === "local_private",
    [formClassification],
  );

  const openCreate = () => {
    setEditing(null);
    setFormTitle("");
    setFormType("semantic");
    setFormContent("");
    setFormClassification("internal");
    setFormTags("");
    setFormStatus("active");
    setFormError(null);
    setEditorOpen(true);
  };

  const openEdit = (item: MemoryItem) => {
    setEditing(item);
    setFormTitle(item.title ?? "");
    setFormType(item.memory_type);
    setFormContent(item.content);
    setFormClassification(
      CLASSIFICATIONS.includes(item.data_classification as DataClassification)
        ? (item.data_classification as DataClassification)
        : "internal",
    );
    setFormTags(item.tags.join(", "));
    setFormStatus(item.status === "archived" ? "archived" : "active");
    setFormError(null);
    setEditorOpen(true);
  };

  const handleSave = async (event: FormEvent) => {
    event.preventDefault();
    if (savingRef.current || !canWrite) return;

    const cleanContent = formContent.trim();
    if (!cleanContent) {
      setFormError("Memory content cannot be blank.");
      return;
    }

    savingRef.current = true;
    setIsSaving(true);
    setFormError(null);
    const tags = parseTags(formTags);

    try {
      if (editing) {
        await authedRequest((token) =>
          api.updateMemory(token, editing.id, {
            title: formTitle.trim() || null,
            content: cleanContent,
            data_classification: formClassification,
            tags,
            ...(editing.status === "active" || editing.status === "archived"
              ? { status: formStatus }
              : {}),
          }),
        );
        pushToast({
          tone: "success",
          title: "Memory updated",
          description: privacyWarning
            ? "Saved locally with cloud embeddings disabled."
            : "Changes saved.",
        });
      } else {
        await authedRequest((token) =>
          api.createMemory(token, {
            memory_type: formType,
            title: formTitle.trim() || null,
            content: cleanContent,
            data_classification: formClassification,
            tags,
          }),
        );
        pushToast({
          tone: "success",
          title: "Memory saved",
          description: privacyWarning
            ? "Stored as lexical-only to protect sensitive content."
            : "Added to your active personal memory.",
        });
      }
      setEditorOpen(false);
      setEditing(null);
      await refetch();
      onMutated?.();
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : "Unable to save memory.",
      );
    } finally {
      savingRef.current = false;
      setIsSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || !canDelete || isDeleting) return;
    setIsDeleting(true);
    try {
      await authedRequest((token) => api.deleteMemory(token, deleteTarget.id));
      pushToast({
        tone: "success",
        title: "Memory deleted",
      });
      setDeleteTarget(null);
      await refetch();
      onMutated?.();
    } catch (err) {
      pushToast({
        tone: "error",
        title: "Failed to delete memory",
        description: err instanceof Error ? err.message : "Please retry.",
      });
    } finally {
      setIsDeleting(false);
    }
  };

  const handleArchiveToggle = async (item: MemoryItem) => {
    if (!canWrite) return;
    const nextStatus = item.status === "archived" ? "active" : "archived";
    try {
      await authedRequest((token) =>
        api.updateMemory(token, item.id, { status: nextStatus }),
      );
      pushToast({
        tone: "success",
        title: nextStatus === "archived" ? "Memory archived" : "Memory restored",
      });
      await refetch();
      onMutated?.();
    } catch (err) {
      pushToast({
        tone: "error",
        title: "Could not update memory status",
        description: err instanceof Error ? err.message : "Please retry.",
      });
    }
  };

  return (
    <div className="space-y-4">
      {/* Filter & Action Toolbar */}
      <div className="flex flex-col gap-3 rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-4">
        <div className="flex flex-wrap items-end gap-3">
          <form
            className="flex min-w-[200px] flex-1 items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              setOffset(0);
              setAppliedQuery(queryInput.trim());
            }}
          >
            <div className="min-w-0 flex-1">
              <label
                htmlFor={searchId}
                className="mb-1 block font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]"
              >
                Filter text
              </label>
              <input
                id={searchId}
                type="search"
                value={queryInput}
                onChange={(e) => setQueryInput(e.target.value)}
                placeholder="Search titles or content..."
                className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-1.5 text-sm text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
              />
            </div>
            <button
              type="submit"
              className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)] transition hover:border-[var(--atlas-accent-primary)]/40"
            >
              Filter
            </button>
          </form>

          <div>
            <label
              htmlFor={typeFilterId}
              className="mb-1 block font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]"
            >
              Type
            </label>
            <select
              id={typeFilterId}
              value={typeFilter}
              onChange={(e) => {
                setOffset(0);
                setTypeFilter(e.target.value as MemoryType | "");
              }}
              className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--atlas-text-primary)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
            >
              <option value="">All types</option>
              {MEMORY_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor={statusFilterId}
              className="mb-1 block font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]"
            >
              Status
            </label>
            <select
              id={statusFilterId}
              value={statusFilter}
              onChange={(e) => {
                setOffset(0);
                setStatusFilter(e.target.value as MemoryStatus | "");
              }}
              className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--atlas-text-primary)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
            >
              <option value="">All statuses</option>
              {MEMORY_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor={classFilterId}
              className="mb-1 block font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]"
            >
              Classification
            </label>
            <select
              id={classFilterId}
              value={classFilter}
              onChange={(e) => {
                setOffset(0);
                setClassFilter(e.target.value as DataClassification | "");
              }}
              className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--atlas-text-primary)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
            >
              <option value="">All levels</option>
              {CLASSIFICATIONS.map((c) => (
                <option key={c} value={c}>
                  {c.replace(/_/g, " ")}
                </option>
              ))}
            </select>
          </div>

          {canWrite && (
            <button
              type="button"
              onClick={openCreate}
              className="rounded-lg bg-[var(--atlas-accent-primary)] px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition hover:brightness-110 atlas-on-accent"
            >
              + Add Memory
            </button>
          )}
        </div>
      </div>

      {/* Create / Edit Panel */}
      {editorOpen && canWrite && (
        <form
          onSubmit={(e) => void handleSave(e)}
          aria-label={editing ? "Edit memory" : "Create memory"}
          className="space-y-4 rounded-2xl border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-bg-surface)] p-5"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[var(--atlas-text-primary)]">
              {editing ? "Edit Memory" : "New Verified Memory"}
            </h3>
            <button
              type="button"
              onClick={() => setEditorOpen(false)}
              className="text-xs text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)]"
            >
              Cancel
            </button>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor={formTitleId}
                className="mb-1 block text-xs font-medium text-[var(--atlas-text-secondary)]"
              >
                Title (optional)
              </label>
              <input
                id={formTitleId}
                type="text"
                maxLength={200}
                value={formTitle}
                onChange={(e) => setFormTitle(e.target.value)}
                placeholder="Concise memory label"
                className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-1.5 text-sm text-[var(--atlas-text-primary)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
              />
            </div>

            {!editing ? (
              <div>
                <label
                  htmlFor={formTypeId}
                  className="mb-1 block text-xs font-medium text-[var(--atlas-text-secondary)]"
                >
                  Memory Type
                </label>
                <select
                  id={formTypeId}
                  value={formType}
                  onChange={(e) => setFormType(e.target.value as MemoryType)}
                  className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-1.5 text-sm text-[var(--atlas-text-primary)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
                >
                  {MEMORY_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div>
                <label
                  htmlFor={formTypeId}
                  className="mb-1 block text-xs font-medium text-[var(--atlas-text-secondary)]"
                >
                  Status
                </label>
                <select
                  id={formTypeId}
                  value={formStatus}
                  disabled={editing.status !== "active" && editing.status !== "archived"}
                  onChange={(e) =>
                    setFormStatus(e.target.value as "active" | "archived")
                  }
                  className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-1.5 text-sm text-[var(--atlas-text-primary)] focus:border-[var(--atlas-accent-primary)] focus:outline-none disabled:opacity-50"
                >
                  <option value="active">active</option>
                  <option value="archived">archived</option>
                </select>
              </div>
            )}

            <div>
              <label
                htmlFor={formClassId}
                className="mb-1 block text-xs font-medium text-[var(--atlas-text-secondary)]"
              >
                Data Classification
              </label>
              <select
                id={formClassId}
                value={formClassification}
                onChange={(e) =>
                  setFormClassification(e.target.value as DataClassification)
                }
                className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-1.5 text-sm text-[var(--atlas-text-primary)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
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
                htmlFor={formTagsId}
                className="mb-1 block text-xs font-medium text-[var(--atlas-text-secondary)]"
              >
                Tags (comma-separated)
              </label>
              <input
                id={formTagsId}
                type="text"
                value={formTags}
                onChange={(e) => setFormTags(e.target.value)}
                placeholder="deployment, preferences, postgres"
                className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-1.5 text-sm text-[var(--atlas-text-primary)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
              />
            </div>
          </div>

          {privacyWarning && (
            <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200">
              <strong>Privacy Protection:</strong>{" "}
              {formClassification.replace(/_/g, " ")} memories are never sent to
              cloud embedding models or cloud planning prompts. They remain
              indexed locally using lexical search only.
            </div>
          )}

          <div>
            <label
              htmlFor={formContentId}
              className="mb-1 block text-xs font-medium text-[var(--atlas-text-secondary)]"
            >
              Content
            </label>
            <textarea
              id={formContentId}
              rows={4}
              maxLength={10000}
              value={formContent}
              onChange={(e) => setFormContent(e.target.value)}
              placeholder="Write a durable preference, constraint, or factual memory..."
              className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-sm text-[var(--atlas-text-primary)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
            />
          </div>

          {formError && (
            <p role="alert" className="text-xs font-medium text-rose-600 dark:text-rose-400">
              {formError}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setEditorOpen(false)}
              className="rounded-lg border border-[var(--atlas-border-strong)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="rounded-lg bg-[var(--atlas-accent-primary)] px-4 py-1.5 text-xs font-semibold text-slate-950 transition hover:brightness-110 disabled:opacity-60 atlas-on-accent"
            >
              {isSaving
                ? "Saving..."
                : editing
                  ? "Save Changes"
                  : "Create Memory"}
            </button>
          </div>
        </form>
      )}

      {/* List States */}
      {isLoading ? (
        <LoadingState label="Loading personal memories..." />
      ) : error ? (
        <ErrorState
          title="Could not load memories"
          error={error}
          onRetry={() => void refetch()}
        />
      ) : !data || data.items.length === 0 ? (
        <EmptyState
          title="No memories match this view"
          description="Create verified memories for preferences, architecture notes, or facts you want ATLAS to recall across missions."
          action={
            canWrite ? (
              <button
                type="button"
                onClick={openCreate}
                className="rounded-lg bg-[var(--atlas-accent-primary)] px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition hover:brightness-110 atlas-on-accent"
              >
                Add Memory
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="space-y-3">
          {isRefreshing && (
            <p className="font-mono text-[11px] text-[var(--atlas-text-muted)]">
              Refreshing...
            </p>
          )}
          <div className="grid gap-3">
            {data.items.map((item) => (
              <article
                key={item.id}
                className="min-w-0 rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-4 transition hover:border-[var(--atlas-border-strong)]"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h3 className="text-sm font-semibold text-[var(--atlas-text-primary)] break-words">
                        {item.title || `${item.memory_type} memory`}
                      </h3>
                      <MemoryStatusBadge status={item.status} />
                      <TrustLevelBadge level={item.trust_level} />
                      <ClassificationBadge
                        classification={item.data_classification}
                      />
                      <EmbeddingStatusBadge status={item.embedding_status} />
                    </div>
                    <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-[var(--atlas-text-secondary)]">
                      {item.content}
                    </p>
                  </div>

                  {(canWrite || canDelete) && (
                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      {canWrite && (
                        <>
                          <button
                            type="button"
                            onClick={() => openEdit(item)}
                            className="rounded-lg border border-[var(--atlas-border-strong)] px-2.5 py-1 text-xs font-medium text-[var(--atlas-text-primary)] transition hover:border-[var(--atlas-accent-primary)]/40"
                          >
                            Edit
                          </button>
                          {(item.status === "active" ||
                            item.status === "archived") && (
                            <button
                              type="button"
                              onClick={() => void handleArchiveToggle(item)}
                              className="rounded-lg border border-[var(--atlas-border-subtle)] px-2.5 py-1 text-xs text-[var(--atlas-text-secondary)] transition hover:border-[var(--atlas-border-strong)] hover:text-[var(--atlas-text-primary)]"
                            >
                              {item.status === "archived"
                                ? "Restore"
                                : "Archive"}
                            </button>
                          )}
                        </>
                      )}
                      {canDelete && (
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(item)}
                          className="rounded-lg border border-rose-500/35 px-2.5 py-1 text-xs font-medium text-rose-700 transition hover:bg-rose-500/10 dark:text-rose-300"
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  )}
                </div>

                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--atlas-border-subtle)] pt-2.5 text-[11px] text-[var(--atlas-text-muted)]">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono uppercase">{item.memory_type}</span>
                    <span>&middot;</span>
                    <span className="font-mono">src:{item.source_type}</span>
                    {item.source_task_id && (
                      <Link
                        href={`/tasks/${encodeURIComponent(item.source_task_id)}`}
                        className="font-mono text-[var(--atlas-accent-primary)] hover:underline"
                      >
                        Mission &rarr;
                      </Link>
                    )}
                    {item.tags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded-md border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--atlas-text-secondary)]"
                      >
                        #{tag}
                      </span>
                    ))}
                  </div>
                  <span className="font-mono tabular-nums">
                    {formatDateTime(item.updated_at)}
                  </span>
                </div>
              </article>
            ))}
          </div>

          <Pagination
            total={data.total}
            limit={PAGE_SIZE}
            offset={offset}
            onPageChange={setOffset}
          />
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete memory?"
        description="This permanently removes the memory and any associated search index entries. This action cannot be undone."
        confirmLabel="Delete Memory"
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
