"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import {
  Alert02Icon,
  ArrowLeft01Icon,
  Folder01Icon,
} from "@hugeicons/core-free-icons";
import { Alert, Button, EmptyState } from "@/components/ui";
import { KeyMintLoader } from "@/components/ui/keymint-loader";
import { Icon } from "@/components/icons";
import { CredentialRow } from "@/features/credentials/credential-row";
import { useVaultData } from "@/features/vault/data";

export default function CategoryDetailsPage() {
  const { id } = useParams<{ id: string }>();
  const [selectedPage, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const vault = useVaultData();
  const category = vault.data?.categories.find((item) => item.id === id);
  const matching = vault.data?.credentials.filter((item) => item.categoryId === id) ?? [];
  const pages = Math.ceil(matching.length / pageSize);
  const page = Math.min(selectedPage, Math.max(1, pages));
  const items = matching.slice((page - 1) * pageSize, page * pageSize);
  return (
    <div className="page" aria-busy={vault.isFetching || undefined}>
      <Link href="/categories" className="link flex gap-1 items-center">
        <Icon icon={ArrowLeft01Icon} size={16} /> Back to folders
      </Link>
      <header className="page-header category-page-header">
        <div className="category-summary">
          <span className="icon-tile" style={{ color: category?.color }}>
            <Icon icon={Folder01Icon} size={22} />
          </span>
          <div>
            <div className="loading-status-inline">
              <h1 className="page-title">{category?.name ?? "Folder"}</h1>
              {vault.isFetching && !vault.isPending && (
                <KeyMintLoader
                  size="sm"
                  variant="inline"
                  label="Refreshing folder contents"
                />
              )}
            </div>
            <p className="page-subtitle">
              {category?._count.credentials ?? 0} saved credential
              {category?._count.credentials === 1 ? "" : "s"}
            </p>
          </div>
        </div>
      </header>
      {vault.isError ? (
        <Alert variant="danger">
          <Icon icon={Alert02Icon} size={17} />
          This folder could not be loaded. Return to folders and try again.
        </Alert>
      ) : vault.isPending ? (
        <KeyMintLoader variant="section" label="Loading folder passwords" />
      ) : items.length ? (
        <>
          <div className="card credential-list">
            {items.map((item) => (
              <CredentialRow key={item.id} credential={item} />
            ))}
          </div>
          <div className="pagination">
            <label className="pagination-size">
              Items per page
              <select
                className="select"
                value={pageSize}
                onChange={(event) => {
                  setPageSize(Number(event.target.value));
                  setPage(1);
                }}
              >
                <option value={10}>10</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>
            </label>
            {pages > 1 && (
              <>
                <Button onClick={() => setPage(page - 1)} disabled={page === 1 || vault.isFetching}>
                  Previous
                </Button>
                <span>Page {page} of {pages}</span>
                <Button onClick={() => setPage(page + 1)} disabled={page === pages || vault.isFetching}>
                  Next
                </Button>
              </>
            )}
          </div>
        </>
      ) : (
        <EmptyState
          icon={<Icon icon={Folder01Icon} size={29} />}
          title="This folder is empty"
        >
          Add a password and assign it to {category?.name ?? "this folder"}
          .
        </EmptyState>
      )}
    </div>
  );
}
