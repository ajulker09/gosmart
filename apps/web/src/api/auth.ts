export interface AuthUser {
  userId: string;
  name: string;
  email: string;
}

export interface LoginRequest {
  email: string;
  password: string;
}

export interface RegisterRequest extends LoginRequest {
  name: string;
}

interface AuthResponse {
  user: AuthUser;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseAuthResponse(value: unknown): AuthResponse {
  if (!isRecord(value) || !isRecord(value.user)) {
    throw new Error("The server returned an invalid authentication response");
  }

  const { userId, name, email } = value.user;
  if (
    typeof userId !== "string" ||
    typeof name !== "string" ||
    typeof email !== "string"
  ) {
    throw new Error("The server returned an invalid authentication response");
  }

  return { user: { userId, name, email } };
}

async function parseError(response: Response): Promise<ApiError> {
  let message = "Something went wrong. Please try again.";

  try {
    const body: unknown = await response.json();
    if (isRecord(body) && typeof body.error === "string") {
      message = body.error;
    }
  } catch {
    // Keep the safe fallback when the response is not JSON.
  }

  return new ApiError(message, response.status);
}

async function postAuthentication(
  path: string,
  body?: LoginRequest | RegisterRequest,
): Promise<AuthResponse | null> {
  const request: RequestInit = {
    method: "POST",
    credentials: "same-origin",
  };
  if (body) {
    request.headers = { "Content-Type": "application/json" };
    request.body = JSON.stringify(body);
  }

  const response = await fetch(path, request);

  if (!response.ok) {
    throw await parseError(response);
  }

  if (response.status === 204) {
    return null;
  }

  return parseAuthResponse(await response.json());
}

export async function register(request: RegisterRequest): Promise<AuthUser> {
  const response = await postAuthentication("/api/auth/register", request);
  if (!response) {
    throw new Error("Registration returned an empty response");
  }
  return response.user;
}

export async function login(request: LoginRequest): Promise<AuthUser> {
  const response = await postAuthentication("/api/auth/login", request);
  if (!response) {
    throw new Error("Login returned an empty response");
  }
  return response.user;
}

export async function logout(): Promise<void> {
  await postAuthentication("/api/auth/logout");
}

export async function getCurrentUser(): Promise<AuthUser | null> {
  const response = await fetch("/api/auth/me", {
    credentials: "same-origin",
  });

  if (response.status === 401) {
    return null;
  }
  if (!response.ok) {
    throw await parseError(response);
  }

  return parseAuthResponse(await response.json()).user;
}
