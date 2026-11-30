import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import { PRIVACY_POLICY_URL } from "@/constants/publicDocs";
import { AboutScreen } from "@/screens/settings/AboutScreen";

afterEach(() => {
  cleanup();
});

describe("AboutScreen", () => {
  it("links to the public Privacy Policy URL", () => {
    render(
      <MemoryRouter>
        <AboutScreen />
      </MemoryRouter>,
    );
    const link = screen.getByRole("link", { name: "Privacy Policy" });
    expect(link).toHaveAttribute("href", PRIVACY_POLICY_URL);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });
});
