ALTER TABLE "Trip"
ADD CONSTRAINT "Trip_totalDistanceMeters_nonnegative"
CHECK ("totalDistanceMeters" >= 0),
ADD CONSTRAINT "Trip_estimatedDurationSeconds_nonnegative"
CHECK ("estimatedDurationSeconds" >= 0);

ALTER TABLE "Stop"
ADD CONSTRAINT "Stop_position_nonnegative"
CHECK ("position" >= 0),
ADD CONSTRAINT "Stop_latitude_range"
CHECK ("latitude" BETWEEN -90 AND 90),
ADD CONSTRAINT "Stop_longitude_range"
CHECK ("longitude" BETWEEN -180 AND 180),
ADD CONSTRAINT "Stop_estimatedDurationSeconds_nonnegative"
CHECK ("estimatedDurationSeconds" >= 0);

ALTER TABLE "EvaluationEvent"
ADD CONSTRAINT "EvaluationEvent_latencyMs_nonnegative"
CHECK ("latencyMs" >= 0),
ADD CONSTRAINT "EvaluationEvent_inputTokens_nonnegative"
CHECK ("inputTokens" IS NULL OR "inputTokens" >= 0),
ADD CONSTRAINT "EvaluationEvent_outputTokens_nonnegative"
CHECK ("outputTokens" IS NULL OR "outputTokens" >= 0),
ADD CONSTRAINT "EvaluationEvent_estimatedCost_nonnegative"
CHECK ("estimatedCost" IS NULL OR "estimatedCost" >= 0);
