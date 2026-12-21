import { argon2id, hash, verify } from "argon2";
import { Prisma } from "../generated/prisma/client.js";
import { getPrismaClient } from "../database.js";
import type { LoginInput, RegisterInput } from "./auth.validation.js";
import { createSession, replaceSession } from "./session.service.js";

const publicUserSelect = {
  userId: true,
  name: true,
  email: true,
} as const;

// A valid Argon2id hash keeps missing-user and wrong-password paths comparable.
const invalidCredentialHash =
  "$argon2id$v=19$m=65536,t=3,p=4$ToAaG9GwkuTwldg4a5jNkA$3p9J6EQIxwoIItKgnrGfqDiP1rpVIjvdOi0x8i0/SJA";

export class DuplicateEmailError extends Error {}
export class InvalidCredentialsError extends Error {}

export async function registerUser(input: RegisterInput) {
  const prisma = getPrismaClient();
  const passwordHash = await hash(input.password, { type: argon2id });

  try {
    return await prisma.$transaction(async (transaction) => {
      const user = await transaction.user.create({
        data: {
          name: input.name,
          email: input.email,
          passwordHash,
        },
        select: publicUserSelect,
      });
      const session = await createSession(user.userId, transaction);

      return { user, session };
    });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      throw new DuplicateEmailError();
    }

    throw error;
  }
}

export async function loginUser(input: LoginInput) {
  const prisma = getPrismaClient();
  const userWithPassword = await prisma.user.findUnique({
    where: { email: input.email },
    select: {
      ...publicUserSelect,
      passwordHash: true,
    },
  });

  let passwordMatches = false;
  try {
    passwordMatches = await verify(
      userWithPassword?.passwordHash ?? invalidCredentialHash,
      input.password,
    );
  } catch {
    passwordMatches = false;
  }

  if (!userWithPassword || !passwordMatches) {
    throw new InvalidCredentialsError();
  }

  const session = await replaceSession(userWithPassword.userId);
  const { passwordHash: _passwordHash, ...user } = userWithPassword;

  return { user, session };
}
