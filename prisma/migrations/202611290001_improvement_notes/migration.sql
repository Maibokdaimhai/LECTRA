BEGIN;
CREATE TYPE "ImprovementNoteStatus" AS ENUM ('PLANNED', 'APPLIED');

CREATE TABLE "TeachingImprovementNote" (
    "surveyId" UUID PRIMARY KEY,
    "issueSummary" TEXT NOT NULL,
    "plannedAction" TEXT NOT NULL,
    "status" "ImprovementNoteStatus" NOT NULL DEFAULT 'PLANNED',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "appliedAt" TIMESTAMPTZ(3),
    CONSTRAINT "TeachingImprovementNote_surveyId_fkey"
        FOREIGN KEY ("surveyId") REFERENCES "Survey"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "TeachingImprovementNote_text_limits"
        CHECK (char_length("issueSummary") BETWEEN 1 AND 2000
           AND char_length("plannedAction") BETWEEN 1 AND 2000
           AND btrim("issueSummary") <> '' AND btrim("plannedAction") <> ''),
    CONSTRAINT "TeachingImprovementNote_revision_check" CHECK ("revision" >= 1),
    CONSTRAINT "TeachingImprovementNote_status_timestamp"
        CHECK (("status" = 'APPLIED') = ("appliedAt" IS NOT NULL))
);
COMMIT;
