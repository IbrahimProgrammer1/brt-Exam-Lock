import crypto from 'node:crypto';
import type { AnswerPayload, QuestionRecord, QuestionType } from '../../shared/types.ts';

export interface AttemptQuestionSelection {
  question: QuestionRecord;
  displayOrder: number;
  optionOrderIds: string[];
  marks: number;
}

export interface ObjectiveScoringBreakdown {
  objectiveMarks: number;
  descriptiveMarks: number | null;
  totalMarks: number;
  resultStatus: 'pending_review' | 'passed' | 'failed';
  hasDescriptiveQuestions: boolean;
  answeredCount: number;
  totalQuestions: number;
}

export function cryptoShuffle<T>(items: readonly T[]): T[] {
  const copy = items.slice();
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = tmp;
  }
  return copy;
}

export function computeAuthoritativeEndsAt(
  startedAtMs: number,
  durationSeconds: number,
  availableUntilIso: string
): string {
  const durationMs = Math.max(1, Math.round(durationSeconds)) * 1000;
  const untilMs = Date.parse(availableUntilIso);
  const targetMs = Number.isNaN(untilMs)
    ? startedAtMs + durationMs
    : Math.min(startedAtMs + durationMs, untilMs);
  return new Date(targetMs).toISOString();
}

export function selectAndOrderQuestionsForAttempt(params: {
  publishedQuestions: QuestionRecord[];
  questionsToSelect: number;
  randomizeQuestions: boolean;
  randomizeOptions: boolean;
}): AttemptQuestionSelection[] {
  const { publishedQuestions, questionsToSelect, randomizeQuestions, randomizeOptions } = params;

  const baseOrdered = randomizeQuestions
    ? cryptoShuffle(publishedQuestions)
    : publishedQuestions
        .slice()
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));

  const chosen = baseOrdered.slice(0, questionsToSelect);

  return chosen.map((question, idx) => {
    const baseOptionIds = question.options
      .slice()
      .sort((a, b) => a.optionOrder - b.optionOrder)
      .map((opt) => opt.id);

    const shouldShuffleOptions =
      (question.questionType === 'mcq_single' || question.questionType === 'mcq_multi') &&
      randomizeOptions &&
      question.shuffleOptions &&
      baseOptionIds.length > 1;

    const optionOrderIds = shouldShuffleOptions ? cryptoShuffle(baseOptionIds) : baseOptionIds;

    return {
      question,
      displayOrder: idx + 1,
      optionOrderIds,
      marks: Number(question.marks),
    };
  });
}

export function isAnswerNonEmpty(questionType: QuestionType, answer: AnswerPayload | undefined): boolean {
  if (!answer) return false;
  if (questionType === 'mcq_single') {
    return typeof answer.selectedOptionId === 'string' && answer.selectedOptionId.trim().length > 0;
  }
  if (questionType === 'mcq_multi') {
    return Array.isArray(answer.selectedOptionIds) && answer.selectedOptionIds.length > 0;
  }
  return typeof answer.textAnswer === 'string' && answer.textAnswer.trim().length > 0;
}

export function scoreObjectiveAttempt(params: {
  questions: Array<{ question: QuestionRecord; attemptMarks: number }>;
  answersByQuestionId: Map<string, AnswerPayload>;
  passingMarks: number;
}): ObjectiveScoringBreakdown {
  const { questions, answersByQuestionId, passingMarks } = params;

  let rawObjective = 0;
  let hasDescriptiveQuestions = false;
  let answeredCount = 0;

  for (const entry of questions) {
    const q = entry.question;
    const answer = answersByQuestionId.get(q.id);
    if (isAnswerNonEmpty(q.questionType, answer)) {
      answeredCount += 1;
    }

    if (q.questionType === 'short_text' || q.questionType === 'long_text') {
      hasDescriptiveQuestions = true;
      continue;
    }

    const correctIds = new Set(
      q.correctAnswer.optionIds && q.correctAnswer.optionIds.length > 0
        ? q.correctAnswer.optionIds
        : q.options.filter((o) => o.isCorrect).map((o) => o.id)
    );
    const maxMarks = Number(entry.attemptMarks || q.marks);
    const penalty = Math.max(0, Number(q.negativeMarks || 0));

    if (q.questionType === 'mcq_single') {
      const selected = answer?.selectedOptionId?.trim();
      if (!selected) {
        continue;
      }
      if (correctIds.has(selected)) {
        rawObjective += maxMarks;
      } else {
        rawObjective -= penalty;
      }
      continue;
    }

    // mcq_multi
    const selectedUnique = Array.from(
      new Set((answer?.selectedOptionIds ?? []).map((id) => id.trim()).filter(Boolean))
    );
    if (selectedUnique.length === 0) {
      continue;
    }

    const scoringMode = q.content.multiSelectScoring ?? 'exact_match';
    if (scoringMode === 'exact_match') {
      const exactMatch =
        selectedUnique.length === correctIds.size &&
        selectedUnique.every((id) => correctIds.has(id));
      rawObjective += exactMatch ? maxMarks : -penalty;
    } else {
      // partial_credit
      const correctPicked = selectedUnique.filter((id) => correctIds.has(id)).length;
      const wrongPicked = selectedUnique.filter((id) => !correctIds.has(id)).length;
      const totalCorrect = Math.max(1, correctIds.size);

      if (wrongPicked === 0) {
        rawObjective += (correctPicked / totalCorrect) * maxMarks;
      } else if (penalty > 0) {
        rawObjective -= penalty;
      } else {
        const netRatio = Math.max(0, correctPicked / totalCorrect - wrongPicked / totalCorrect);
        rawObjective += netRatio * maxMarks;
      }
    }
  }

  const roundedObjective = Math.round(rawObjective * 100) / 100;
  const objectiveMarks = Math.max(0, roundedObjective);

  if (hasDescriptiveQuestions) {
    return {
      objectiveMarks,
      descriptiveMarks: null,
      totalMarks: objectiveMarks,
      resultStatus: 'pending_review',
      hasDescriptiveQuestions: true,
      answeredCount,
      totalQuestions: questions.length,
    };
  }

  const totalMarks = objectiveMarks;
  return {
    objectiveMarks,
    descriptiveMarks: 0,
    totalMarks,
    resultStatus: totalMarks >= passingMarks ? 'passed' : 'failed',
    hasDescriptiveQuestions: false,
    answeredCount,
    totalQuestions: questions.length,
  };
}
