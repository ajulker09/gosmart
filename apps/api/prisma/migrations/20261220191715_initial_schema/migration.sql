-- CreateEnum
CREATE TYPE "TripStatus" AS ENUM ('PLANNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "StopType" AS ENUM ('ORIGIN', 'WAYPOINT', 'DESTINATION');

-- CreateEnum
CREATE TYPE "StopStatus" AS ENUM ('PENDING', 'VISITED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "EvaluationEventType" AS ENUM ('MODEL_CALL', 'TOOL_CALL', 'VALIDATION', 'REQUEST_OUTCOME');

-- CreateEnum
CREATE TYPE "EvaluationStatus" AS ENUM ('SUCCESS', 'FAILURE', 'TIMEOUT');

-- CreateTable
CREATE TABLE "User" (
    "userId" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "Session" (
    "sessionId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("sessionId")
);

-- CreateTable
CREATE TABLE "PlanningSession" (
    "planningSessionId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "context" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,
    "expiresAt" TIMESTAMPTZ(6) NOT NULL DEFAULT (now() + interval '24 hours'),

    CONSTRAINT "PlanningSession_pkey" PRIMARY KEY ("planningSessionId")
);

-- CreateTable
CREATE TABLE "Trip" (
    "tripId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "status" "TripStatus" NOT NULL DEFAULT 'PLANNED',
    "totalDistanceMeters" INTEGER NOT NULL,
    "estimatedDurationSeconds" INTEGER NOT NULL,
    "arrivalDeadline" TIMESTAMPTZ(6),
    "constraints" JSONB,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,
    "completedAt" TIMESTAMPTZ(6),

    CONSTRAINT "Trip_pkey" PRIMARY KEY ("tripId")
);

-- CreateTable
CREATE TABLE "Stop" (
    "stopId" UUID NOT NULL,
    "tripId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "type" "StopType" NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "providerPlaceId" TEXT,
    "estimatedDurationSeconds" INTEGER NOT NULL,
    "status" "StopStatus" NOT NULL DEFAULT 'PENDING',

    CONSTRAINT "Stop_pkey" PRIMARY KEY ("stopId")
);

-- CreateTable
CREATE TABLE "RoutingPreference" (
    "preferenceId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "avoidHighways" BOOLEAN NOT NULL DEFAULT false,
    "avoidTolls" BOOLEAN NOT NULL DEFAULT false,
    "avoidFerries" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "RoutingPreference_pkey" PRIMARY KEY ("preferenceId")
);

-- CreateTable
CREATE TABLE "PersonalPreference" (
    "preferenceId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "category" TEXT NOT NULL,
    "preference" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "PersonalPreference_pkey" PRIMARY KEY ("preferenceId")
);

-- CreateTable
CREATE TABLE "EvaluationEvent" (
    "eventId" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "eventType" "EvaluationEventType" NOT NULL,
    "operationName" TEXT NOT NULL,
    "status" "EvaluationStatus" NOT NULL,
    "latencyMs" INTEGER NOT NULL,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "estimatedCost" DECIMAL(12,6),
    "errorCode" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EvaluationEvent_pkey" PRIMARY KEY ("eventId")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "Session_userId_key" ON "Session"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Session_tokenHash_key" ON "Session"("tokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "PlanningSession_userId_key" ON "PlanningSession"("userId");

-- CreateIndex
CREATE INDEX "Trip_userId_createdAt_idx" ON "Trip"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Stop_tripId_position_key" ON "Stop"("tripId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "RoutingPreference_userId_key" ON "RoutingPreference"("userId");

-- CreateIndex
CREATE INDEX "PersonalPreference_userId_category_idx" ON "PersonalPreference"("userId", "category");

-- CreateIndex
CREATE INDEX "EvaluationEvent_requestId_createdAt_idx" ON "EvaluationEvent"("requestId", "createdAt");

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanningSession" ADD CONSTRAINT "PlanningSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Trip" ADD CONSTRAINT "Trip_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Stop" ADD CONSTRAINT "Stop_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("tripId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoutingPreference" ADD CONSTRAINT "RoutingPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PersonalPreference" ADD CONSTRAINT "PersonalPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("userId") ON DELETE CASCADE ON UPDATE CASCADE;
