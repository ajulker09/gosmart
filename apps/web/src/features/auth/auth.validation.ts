const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface LoginErrors {
  email?: string;
  password?: string;
}

export interface RegistrationErrors extends LoginErrors {
  name?: string;
}

export function validateEmail(email: string): string | undefined {
  const normalized = email.trim();
  if (!normalized) {
    return "Enter your email address.";
  }
  if (normalized.length > 254 || !emailPattern.test(normalized)) {
    return "Enter a valid email address.";
  }
  return undefined;
}

export function validateLogin(input: {
  email: string;
  password: string;
}): LoginErrors {
  const errors: LoginErrors = {};
  const emailError = validateEmail(input.email);
  if (emailError) {
    errors.email = emailError;
  }
  if (!input.password) {
    errors.password = "Enter your password.";
  }
  return errors;
}

export function validateRegistration(input: {
  name: string;
  email: string;
  password: string;
}): RegistrationErrors {
  const errors: RegistrationErrors = validateLogin(input);
  const name = input.name.trim();
  if (!name) {
    errors.name = "Enter your name.";
  } else if (name.length > 100) {
    errors.name = "Name must be 100 characters or fewer.";
  }
  if (input.password && input.password.length < 12) {
    errors.password = "Password must be at least 12 characters.";
  } else if (input.password.length > 128) {
    errors.password = "Password must be 128 characters or fewer.";
  }
  return errors;
}
