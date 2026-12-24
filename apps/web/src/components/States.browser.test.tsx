// What the app says when it's offline, and the question it asks before anything irreversible.
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";
import { confirmAction, ConfirmHost } from "./Confirm";
import { OfflineBanner } from "./OfflineBanner";

afterEach(() => vi.restoreAllMocks());

it("says you're offline as soon as the browser knows, and stops when it's back", async () => {
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  const screen = await render(<OfflineBanner />);
  await expect.element(screen.getByRole("status")).toBeEmptyDOMElement();
  const go = (up: boolean) => {
    online.mockReturnValue(up);
    act(() => void dispatchEvent(new Event(up ? "online" : "offline")));
  };
  go(false);
  await expect.element(screen.getByText(/You're offline/)).toBeInTheDocument();
  go(true);
  await expect.element(screen.getByText(/You're offline/)).not.toBeInTheDocument();
});

it("resolves true only for the action, with Cancel focused and Escape meaning no", async () => {
  const screen = await render(<ConfirmHost />);
  const ask = () => confirmAction({ title: "Delete Duck?", body: "For good.", action: "Delete agent" });
  const no = ask();
  await expect.element(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  expect(await no).toBe(false);
  const yes = ask();
  await screen.getByRole("button", { name: "Delete agent" }).click();
  expect(await yes).toBe(true);
});
