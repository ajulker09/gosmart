import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { AuthProvider } from "../features/auth/AuthContext";

const authenticatedUser = {
  userId: "55b7595d-568e-4275-8ff7-0f9e92956631",
  name: "Ada Lovelace",
  email: "ada@example.com",
};

let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function emptyResponse(status = 204): Response {
  return new Response(null, { status });
}

function renderApplication(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AuthProvider>
        <App />
      </AuthProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    String(input) === "/api/conversations"
      ? Promise.resolve(jsonResponse({ conversations: [], nextCursor: null }))
      : fetchMock(input, init));
});

describe("frontend authentication", () => {
  it("validates the login form and toggles password visibility", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "Unauthorized" }, 401));
    const user = userEvent.setup();
    renderApplication("/login");

    await screen.findByRole("heading", { name: "Welcome back" });
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(screen.getByText("Enter your email address.")).toBeInTheDocument();
    expect(screen.getByText("Enter your password.")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const password = screen.getByLabelText("Password");
    await user.type(password, "visible-password");
    expect(password).toHaveAttribute("type", "password");
    await user.click(screen.getByRole("button", { name: "Show password" }));
    expect(password).toHaveAttribute("type", "text");
  });

  it("validates registration name, email, and password", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "Unauthorized" }, 401));
    const user = userEvent.setup();
    renderApplication("/register");

    await screen.findByRole("heading", { name: "Create your account" });
    await user.click(screen.getByRole("button", { name: "Create account" }));

    expect(screen.getByText("Enter your name.")).toBeInTheDocument();
    expect(screen.getByText("Enter your email address.")).toBeInTheDocument();
    expect(screen.getByText("Enter your password.")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("logs in successfully and sends credentials through the relative API", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ error: "Unauthorized" }, 401))
      .mockResolvedValueOnce(jsonResponse({ user: authenticatedUser }));
    const user = userEvent.setup();
    renderApplication("/login");

    await screen.findByRole("heading", { name: "Welcome back" });
    await user.type(screen.getByLabelText("Email address"), "ada@example.com");
    await user.type(screen.getByLabelText("Password"), "correct-password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(
      await screen.findByRole("heading", { name: "Hi, Ada Lovelace." }),
    ).toBeInTheDocument();
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/auth/login",
      expect.objectContaining({
        method: "POST",
        credentials: "same-origin",
        body: JSON.stringify({
          email: "ada@example.com",
          password: "correct-password",
        }),
      }),
    );
  });

  it("registers successfully and enters the protected dashboard", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ error: "Unauthorized" }, 401))
      .mockResolvedValueOnce(jsonResponse({ user: authenticatedUser }, 201));
    const user = userEvent.setup();
    renderApplication("/register");

    await screen.findByRole("heading", { name: "Create your account" });
    await user.type(screen.getByLabelText("Full name"), "Ada Lovelace");
    await user.type(screen.getByLabelText("Email address"), "ada@example.com");
    await user.type(
      screen.getByLabelText("Password"),
      "correct-horse-battery-staple",
    );
    await user.click(screen.getByRole("button", { name: "Create account" }));

    expect(
      await screen.findByText("Authenticated as ada@example.com"),
    ).toBeInTheDocument();
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/auth/register",
      expect.objectContaining({ method: "POST", credentials: "same-origin" }),
    );
  });

  it("shows a safe server error when authentication fails", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ error: "Unauthorized" }, 401))
      .mockResolvedValueOnce(
        jsonResponse({ error: "Invalid email or password" }, 401),
      );
    const user = userEvent.setup();
    renderApplication("/login");

    await screen.findByRole("heading", { name: "Welcome back" });
    await user.type(screen.getByLabelText("Email address"), "ada@example.com");
    await user.type(screen.getByLabelText("Password"), "wrong-password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Invalid email or password",
    );
    expect(screen.getByRole("heading", { name: "Welcome back" })).toBeInTheDocument();
  });

  it("restores authentication before showing protected content", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ user: authenticatedUser }));
    renderApplication("/dashboard");

    expect(screen.getByRole("status")).toHaveTextContent("Checking your session");
    expect(screen.queryByText("Authenticated as ada@example.com")).not.toBeInTheDocument();
    expect(
      await screen.findByText("Authenticated as ada@example.com"),
    ).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/api/auth/me", {
      credentials: "same-origin",
    });
  });

  it("redirects an unauthenticated protected route to login", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "Unauthorized" }, 401));
    renderApplication("/dashboard");

    expect(
      await screen.findByRole("heading", { name: "Welcome back" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Your planning space")).not.toBeInTheDocument();
  });

  it("redirects an authenticated user away from the login page", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ user: authenticatedUser }));
    renderApplication("/login");

    expect(
      await screen.findByText("Authenticated as ada@example.com"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Welcome back" })).not.toBeInTheDocument();
  });

  it("logs out and returns to the login page", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ user: authenticatedUser }))
      .mockResolvedValueOnce(emptyResponse());
    const user = userEvent.setup();
    renderApplication("/dashboard");

    await user.click(
      await screen.findByRole("button", { name: "Open profile menu" }),
    );
    await user.click(screen.getByRole("button", { name: "Sign out" }));

    expect(
      await screen.findByRole("heading", { name: "Welcome back" }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(2, "/api/auth/logout", {
        method: "POST",
        credentials: "same-origin",
      });
    });
  });
});
