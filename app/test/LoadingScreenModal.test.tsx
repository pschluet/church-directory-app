import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { LoadingScreensDto, SavedLoadingScreenDto } from "@shared";
import { LoadingScreenModal } from "../src/components/LoadingScreenModal";
import { chooseOption, renderWithProviders } from "./utils";

/** Choosing, making and changing the church's loading screen. */

const apiMock = vi.fn();
vi.mock("../src/lib/api", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/api")>("../src/lib/api");
  return { ...actual, api: (...args: unknown[]) => apiMock(...args) };
});
const reload = vi.fn(() => Promise.resolve());
vi.mock("../src/context/MeContext", () => ({
  useMe: () => ({ organizationId: "org-1", reload }),
}));

// It decodes with createImageBitmap, which jsdom does not have.
vi.mock("../src/components/PhotoCropper", () => ({
  PhotoCropper: () => <div role="dialog" aria-label="cropper" />,
}));

const LENT: SavedLoadingScreenDto = {
  id: "7d1f1c1e-0000-4000-8000-000000000001",
  name: "Lent",
  photoKey: null,
  artwork: "NONE",
  imageUrl: null,
  greeting: "Forgive me, a sinner",
  animation: "FADE",
  background: "PURPLE",
};
const DATA: LoadingScreensDto = {
  selection: { kind: "CUSTOM", id: LENT.id },
  seconds: 3,
  exit: "FADE",
  screens: [LENT],
};
const LIBRARY = "/organizations/current/loading-screens";

const onClose = vi.fn();
const show = (data = DATA) =>
  renderWithProviders(<LoadingScreenModal data={data} onClose={onClose} />);
const card = (name: string) => within(screen.getByRole("listitem", { name }));

beforeEach(() => {
  apiMock.mockReset().mockResolvedValue({});
  reload.mockClear();
  onClose.mockClear();
});

describe("LoadingScreenModal", () => {
  it("offers the standard screens with their greetings, and marks the one in use", () => {
    show();
    expect(card("Christmas").getByText("Christ is Born!")).toBeInTheDocument();
    expect(card("Theophany").getByText("Christ is Baptized!")).toBeInTheDocument();
    expect(card("Pascha").getByText("Christ is Risen!")).toBeInTheDocument();
    expect(card("Lent").getByText("In use")).toBeInTheDocument();
    expect(card("Lent").queryByRole("button", { name: "Use Lent" })).toBeNull();
  });

  it("uses a standard one", async () => {
    show();
    await userEvent.click(screen.getByRole("button", { name: "Use Christmas" }));
    expect(apiMock).toHaveBeenCalledWith("/organizations/current/loading-screen", {
      method: "PUT",
      body: { kind: "PRESET", preset: "CHRISTMAS" },
    });
    await waitFor(() => expect(reload).toHaveBeenCalled());
  });

  it("sets how long it stays up", async () => {
    show();
    const duration = screen.getByRole("combobox", { name: "Show it for" });
    expect(duration).toHaveTextContent("3 seconds");
    await chooseOption(duration, "0");
    expect(apiMock).toHaveBeenCalledWith("/organizations/current/loading-screen-timing", {
      method: "PUT",
      body: { seconds: 0 },
    });
  });

  it("sets how it ends, and plays the whole thing", async () => {
    show({ ...DATA, seconds: 1, exit: "NONE" });
    await chooseOption(screen.getByRole("combobox", { name: "Ending animation" }), "CIRCLE");
    expect(apiMock).toHaveBeenCalledWith("/organizations/current/loading-screen-timing", {
      method: "PUT",
      body: { exit: "CIRCLE" },
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "Preview" })).toBeEnabled());

    await userEvent.click(screen.getByRole("button", { name: "Preview" }));
    const overlay = () => screen.queryByRole("button", { name: "Skip the loading screen" });
    expect(overlay()).toBeInTheDocument();
    // Escape ends the preview, not the dialog behind it.
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(overlay()).toBeNull());
    expect(onClose).not.toHaveBeenCalled();
  });

  it("has no time to set for the default, which never waits", () => {
    show({ ...DATA, selection: { kind: "DEFAULT" } });
    const duration = screen.getByRole("combobox", { name: "Show it for" });
    expect(duration).toBeDisabled();
    expect(duration).toHaveTextContent("As fast as possible");
    expect(screen.getByRole("combobox", { name: "Ending animation" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Preview" })).toBeDisabled();
  });

  it("customizes a standard one as a new screen", async () => {
    show();
    await userEvent.click(screen.getByRole("button", { name: "Customize Pascha" }));
    const text = screen.getByLabelText("Text");
    expect(text).toHaveValue("Christ is Risen!");
    await userEvent.clear(text);
    await userEvent.type(text, "Truly He is Risen!");
    await chooseOption(screen.getByRole("combobox", { name: "Animation" }), "ZOOM");
    await userEvent.click(screen.getByRole("button", { name: "Save and use" }));
    expect(apiMock).toHaveBeenCalledWith(LIBRARY, {
      method: "POST",
      body: {
        name: "Our Pascha",
        artwork: "PASCHA",
        photoKey: null,
        greeting: "Truly He is Risen!",
        animation: "ZOOM",
        background: "RED",
        use: true,
      },
    });
    expect(await screen.findByRole("button", { name: "Create your own" })).toBeInTheDocument();
  });

  it("customizes Theophany with its own picture, animation and background", async () => {
    show();
    await userEvent.click(screen.getByRole("button", { name: "Customize Theophany" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(apiMock).toHaveBeenCalledWith(LIBRARY, {
      method: "POST",
      body: expect.objectContaining({
        name: "Our Theophany",
        artwork: "THEOPHANY",
        greeting: "Christ is Baptized!",
        animation: "RIPPLE",
        background: "JORDAN",
      }),
    });
  });

  it("edits a saved one in place", async () => {
    show();
    await userEvent.click(screen.getByRole("button", { name: "Edit Lent" }));
    // Already in use, so there is nothing for "Save and use" to add.
    expect(screen.queryByRole("button", { name: "Save and use" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(apiMock).toHaveBeenCalledWith(
      `${LIBRARY}/${LENT.id}`,
      expect.objectContaining({ method: "PATCH" })
    );
  });

  it("will not save one with no image, or nothing to show", async () => {
    show();
    await userEvent.click(screen.getByRole("button", { name: "Create your own" }));
    await userEvent.type(screen.getByLabelText(/^Name/), "Mine");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/upload an image/i);
    await chooseOption(screen.getByRole("combobox", { name: "Picture" }), "NONE");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/add some text or a picture/i);
    expect(apiMock).not.toHaveBeenCalled();
  });

  it("says what deleting the one in use does", async () => {
    show();
    await userEvent.click(screen.getByRole("button", { name: "Delete Lent" }));
    const dialog = within(screen.getByRole("dialog", { name: /delete/i }));
    expect(dialog.getByText(/go back to the default/i)).toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "Delete" }));
    expect(apiMock).toHaveBeenCalledWith(`${LIBRARY}/${LENT.id}`, { method: "DELETE" });
  });

  it("keeps the draft when Escape closes something on top of it, and asks before losing it", async () => {
    const { container } = show();
    await userEvent.click(screen.getByRole("button", { name: "Edit Lent" }));
    await userEvent.type(screen.getByLabelText("Text"), "!");

    await userEvent.click(screen.getByRole("button", { name: "Full-screen preview" }));
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("button", { name: "Close preview" })).toBeNull();
    expect(screen.queryByRole("dialog", { name: /discard/i })).toBeNull();
    expect(screen.getByLabelText("Text")).toHaveValue("Forgive me, a sinner!");

    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: /discard/i })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));

    await chooseOption(screen.getByRole("combobox", { name: "Picture" }), "IMAGE");
    const input = (container.ownerDocument as Document).querySelector<HTMLInputElement>(
      'input[type="file"]'
    )!;
    await userEvent.upload(input, new File(["x"], "icon.png", { type: "image/png" }));
    await screen.findByRole("dialog", { name: "cropper" });
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: /discard/i })).toBeNull();
    expect(screen.getByLabelText("Text")).toHaveValue("Forgive me, a sinner!");
  });
});
