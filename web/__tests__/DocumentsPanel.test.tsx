import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { DocumentsPanel } from "@/components/DocumentsPanel";

describe("DocumentsPanel", () => {
  it("clearly informs users that uploaded files and vectors are deleted after 24 hours", () => {
    render(
      <DocumentsPanel
        documents={[]}
        selectedDocIds={[]}
        uploads={[]}
        loading={false}
        error={null}
        onUploadFiles={vi.fn()}
        onDismissUpload={vi.fn()}
        onToggleSelect={vi.fn()}
        onClearSelection={vi.fn()}
        onDeleteDocument={vi.fn()}
        onDeleteAllData={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(
      screen.getByText(/deleted after 24 hours/i)
    ).toBeInTheDocument();
  });
});
