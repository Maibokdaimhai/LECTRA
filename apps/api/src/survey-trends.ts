import type { PoolClient } from 'pg';
import { canReleaseAnonymousQuestion, ratingMean } from './feedback-rules.js';

type TrendRow = {
    mode: 'IDENTIFIED' | 'ANONYMOUS';
    metricVersion: string;
    prompt: string;
    ratingMinLabel: string;
    ratingMaxLabel: string;
    scaleInterpretation: string;
    questionId: string;
    surveyId: string;
    lectureId: string;
    lectureTitle: string;
    lectureDate: string;
    sectionCode: string;
    term: string;
    counts: number[];
};
type LectureResult = {
    questionId: string;
    surveyId: string;
    lectureId: string;
    lectureTitle: string;
    lectureDate: string;
    sectionCode: string;
    term: string;
    mean: string | null;
    answeredCount: number;
};
type Filters = {
    ownerId: string;
    courseId: string;
    sectionId: string | null;
    dateFrom: string | null;
    dateTo: string | null;
};

export async function surveyTrends(db: PoolClient, filters: Filters) {
    const { ownerId, courseId, sectionId, dateFrom, dateTo } = filters;
    const { rows } = await db.query<TrendRow>(`
        SELECT s.mode, q."metricVersion", q.prompt, q."ratingMinLabel", q."ratingMaxLabel", q."scaleInterpretation",
               q.id AS "questionId", s.id AS "surveyId", l.id AS "lectureId", l.title AS "lectureTitle",
               l."lectureDate"::text, sec."sectionCode", sec.term,
               ARRAY[
                   count(*) FILTER (WHERE a."ratingValue"=1), count(*) FILTER (WHERE a."ratingValue"=2),
                   count(*) FILTER (WHERE a."ratingValue"=3), count(*) FILTER (WHERE a."ratingValue"=4),
                   count(*) FILTER (WHERE a."ratingValue"=5)
               ]::int[] AS counts
          FROM "Section" sec
          JOIN "Lecture" l ON l."sectionId"=sec.id
          JOIN "Survey" s ON s."lectureId"=l.id AND s."ownerId"=sec."ownerId"
          JOIN "Question" q ON q."surveyId"=s.id
          JOIN "Answer" a ON a."surveyId"=s.id AND a."questionId"=q.id
         WHERE sec."ownerId"=$1 AND sec."courseId"=$2
           AND ($3::uuid IS NULL OR sec.id=$3)
           AND ($4::date IS NULL OR l."lectureDate">=$4)
           AND ($5::date IS NULL OR l."lectureDate"<=$5)
           AND s.status='CLOSED' AND s.mode IN ('IDENTIFIED','ANONYMOUS')
           AND q.type='RATING' AND q."metricVersion" IS NOT NULL
           AND q."ratingMin"=1 AND q."ratingMax"=5 AND a."ratingValue" BETWEEN 1 AND 5
         GROUP BY sec.id,l.id,s.id,q.id
         ORDER BY l."lectureDate",l.sequence,l.id,q.position
    `, [ownerId, courseId, sectionId, dateFrom, dateTo]);

    const groups = new Map<string, {
        mode: TrendRow['mode'];
        metricVersion: string;
        prompt: string;
        ratingScale: { min: number; max: number; minLabel: string; maxLabel: string; interpretation: string };
        sum: number;
        answeredCount: number;
        lectures: LectureResult[];
    }>();
    for (const row of rows) {
        if (row.mode === 'ANONYMOUS' && !canReleaseAnonymousQuestion(row.counts))
            continue;

        const { mode, metricVersion, prompt, ratingMinLabel, ratingMaxLabel, scaleInterpretation } = row;
        const key = JSON.stringify([mode, metricVersion, prompt, ratingMinLabel, ratingMaxLabel, scaleInterpretation]);
        let group = groups.get(key);
        if (!group) {
            group = {
                mode, metricVersion, prompt,
                ratingScale: { min: 1, max: 5, minLabel: ratingMinLabel, maxLabel: ratingMaxLabel, interpretation: scaleInterpretation },
                sum: 0, answeredCount: 0, lectures: [],
            };
            groups.set(key, group);
        }
        const answeredCount = row.counts.reduce((total, count) => total + count, 0);
        const sum = row.counts.reduce((total, count, index) => total + count * (index + 1), 0);
        group.sum += sum;
        group.answeredCount += answeredCount;
        const { questionId, surveyId, lectureId, lectureTitle, lectureDate, sectionCode, term } = row;
        group.lectures.push({ questionId, surveyId, lectureId, lectureTitle, lectureDate, sectionCode, term, mean: ratingMean(sum, answeredCount), answeredCount });
    }
    return Array.from(groups.values(), ({ sum, ...group }) => ({
        ...group, mean: ratingMean(sum, group.answeredCount),
        lectureCount: new Set(group.lectures.map(lecture => lecture.lectureId)).size,
    }));
}
