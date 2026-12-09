// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import CategoryDetailsPage from "@/app/(vault)/categories/[id]/page";

vi.mock("next/navigation", () => ({ useParams: () => ({ id: "folder" }) }));
vi.mock("@/features/vault/data", () => ({
  useVaultData: () => ({
    data: {
      categories: [{ id: "folder", name: "Test folder", _count: { credentials: 65 } }],
      credentials: Array.from({ length: 65 }, (_, index) => ({
        id: String(index + 1),
        categoryId: "folder",
      })),
    },
  }),
}));
vi.mock("@/features/credentials/credential-row", () => ({
  CredentialRow: ({ credential }: { credential: { id: string } }) => (
    <div>Credential {credential.id}</div>
  ),
}));

afterEach(cleanup);

it("defaults to ten and resets pagination when the page size changes", () => {
  render(<CategoryDetailsPage />);

  const rows = () => screen.getAllByText(/^Credential \d+$/);
  const size = screen.getByRole("combobox", { name: "Items per page" });
  const next = () => screen.getByRole("button", { name: "Next" });

  expect(size).toHaveValue("10");
  expect(rows()).toHaveLength(10);
  fireEvent.click(next());
  expect(screen.getByText("Page 2 of 7")).toBeVisible();

  fireEvent.change(size, { target: { value: "50" } });
  expect(screen.getByText("Page 1 of 2")).toBeVisible();
  expect(rows()).toHaveLength(50);
  fireEvent.click(next());
  expect(rows()).toHaveLength(15);

  fireEvent.change(size, { target: { value: "100" } });
  expect(rows()).toHaveLength(65);
  expect(screen.queryByRole("button", { name: "Next" })).not.toBeInTheDocument();

  fireEvent.change(size, { target: { value: "10" } });
  expect(screen.getByText("Page 1 of 7")).toBeVisible();
  expect(rows()).toHaveLength(10);
});
