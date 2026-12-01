import type { PoolClient } from 'pg';
import { fail } from './http.js';

type NoteText = { issueSummary: string; plannedAction: string };
type NoteUpdate = NoteText & { expectedRevision: number; status?: 'PLANNED' | 'APPLIED' | undefined };

const projection = '"issueSummary","plannedAction",status,revision,"createdAt","updatedAt","appliedAt"';

export async function readImprovementNote(db: PoolClient, surveyId: string) {
    const { rows } = await db.query(`SELECT ${projection} FROM "TeachingImprovementNote" WHERE "surveyId"=$1`, [surveyId]);
    return rows[0] ?? null;
}

export async function createImprovementNote(db: PoolClient, surveyId: string, note: NoteText) {
    const { rows } = await db.query(`
        INSERT INTO "TeachingImprovementNote" ("surveyId","issueSummary","plannedAction")
        VALUES ($1,$2,$3) ON CONFLICT ("surveyId") DO NOTHING RETURNING ${projection}
    `, [surveyId, note.issueSummary, note.plannedAction]);
    if (!rows[0])
        fail(409, 'NOTE_ALREADY_EXISTS', 'A private note already exists. Reload the saved note.');
    return rows[0];
}

export async function updateImprovementNote(db: PoolClient, surveyId: string, note: NoteUpdate) {
    const { rows } = await db.query(`
        UPDATE "TeachingImprovementNote"
           SET "issueSummary"=$2, "plannedAction"=$3, revision=revision+1,
               "updatedAt"=statement_timestamp(),
               "appliedAt"=CASE
                   WHEN COALESCE($4,status)='PLANNED' THEN NULL
                   WHEN status='APPLIED' THEN "appliedAt"
                   ELSE statement_timestamp()
               END,
               status=COALESCE($4,status)
         WHERE "surveyId"=$1 AND revision=$5
         RETURNING ${projection}
    `, [surveyId, note.issueSummary, note.plannedAction, note.status ?? null, note.expectedRevision]);
    if (!rows[0])
        fail(409, 'REVISION_CONFLICT', 'The note has changed. Reload the saved note before editing again.');
    return rows[0];
}
