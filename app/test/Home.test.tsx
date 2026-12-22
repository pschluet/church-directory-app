import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { Home } from "../src/App";

function Where() {
  const { pathname, search } = useLocation();
  return <p>{pathname + search}</p>;
}

function open(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route index element={<Home />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>
  );
}

describe("opening the app", () => {
  it("lands on Groups", () => {
    open("/");
    expect(screen.getByText("/groups")).toBeInTheDocument();
  });

  it("still honours a directory search from when that was the first page", () => {
    open("/?q=anna&accountHoldersOnly=true");
    expect(screen.getByText("/directory?q=anna&accountHoldersOnly=true")).toBeInTheDocument();
  });
});
